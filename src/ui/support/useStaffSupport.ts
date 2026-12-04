import { notify } from "../../application/boot";
import { getPrefs } from "../../application/prefs";
import { paused } from "../../sync/status";
import { supportAlerts, supportTag } from "../../sync/supportAlerts";
import { showWakeNoticeOnce } from "../../sw/swPrefs";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useEngine, useOrbit } from "../../application/orbit";
import { text as uiText } from "../../i18n";
import {
  expireStaffRead,
  GRIIPBUDDY_SUPPORT_CALLS_FEATURE,
  GRIIPBUDDY_SUPPORT_FEATURE,
  reconcileStaffQueue,
  supportCases,
  supportMarkets,
  type StaffSupportQueue,
  type SupportCase,
} from "../../sync/griipBuddySupport";

const POLL_MS = 25_000;
const INBOX_POLL_MS = 6_000;
export const isUnreadForStaff = (item: SupportCase, agentId: string) => Boolean(item.unread && (!item.markers?.folder || item.markers.folder === "inbox") && (!item.assigneeId || item.assigneeId === agentId));
export function useStaffSupport(inInbox: boolean) {
  const engine = useEngine();
  const enabled = useOrbit((s) => s.server?.features.includes(GRIIPBUDDY_SUPPORT_FEATURE));
  const callsEnabled = useOrbit((s) => s.server?.features.includes(GRIIPBUDDY_SUPPORT_CALLS_FEATURE) === true);
  const [queue, setQueue] = useState<StaffSupportQueue | null>(null);
  const [scopeUnavailable, setScopeUnavailable] = useState(false);
  const [refreshUnavailable, setRefreshUnavailable] = useState(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!enabled || document.visibilityState === "hidden") return;
    request.current?.abort();
    const attempt = new AbortController();
    request.current = attempt;
    const revokeScope = () => {
      setScopeUnavailable(true);
      setRefreshUnavailable(false);
      setQueue(null);
    };
    const clearDeadline = expireStaffRead(request, attempt, 18_000, () => setRefreshUnavailable(true));
    try {
      const scope = await supportMarkets(engine, attempt.signal);
      if (attempt.signal.aborted) return;
      if (scope.agentId !== engine.device.userId) {
        revokeScope();
        return;
      }
      // Apply authenticated scope changes before waiting for the independent market reads.
      setScopeUnavailable(false);
      setQueue((previous) => reconcileStaffQueue(previous, scope));
      const results = await Promise.allSettled(
        scope.markets.map(async (market) => {
          try {
            return await supportCases(engine, market, attempt.signal);
          } catch (cause) {
            if (!attempt.signal.aborted && cause instanceof ApiError) {
              if (cause.status === 401) {
                revokeScope();
                request.current = null;
                attempt.abort();
              } else if (cause.status === 403) {
                setQueue((previous) =>
                  previous?.agentId === scope.agentId
                    ? {
                        ...previous,
                        markets: previous.markets.filter((id) => id !== market),
                        cases: previous.cases.filter((item) => item.marketId !== market),
                        blockedMarkets: [...new Set([...previous.blockedMarkets, market])],
                      }
                    : previous,
                );
              }
            }
            throw cause;
          }
        }),
      );
      if (attempt.signal.aborted) return;
      setRefreshUnavailable(false);
      setQueue((previous) => reconcileStaffQueue(previous, scope, results));
    } catch (cause) {
      if (!attempt.signal.aborted) {
        if (cause instanceof ApiError && [401, 403].includes(cause.status)) revokeScope();
        else setRefreshUnavailable(true);
      }
    } finally {
      clearDeadline();
      if (request.current === attempt) request.current = null;
    }
  }, [enabled, engine]);

  useEffect(() => {
    if (!enabled) return;
    const reload = () => {
      if (!request.current) void refresh();
    };
    reload();
    const interval = window.setInterval(reload, inInbox ? INBOX_POLL_MS : POLL_MS);
    window.addEventListener("online", reload);
    document.addEventListener("visibilitychange", reload);
    return () => {
      request.current?.abort();
      request.current = null;
      window.clearInterval(interval);
      window.removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", reload);
    };
  }, [enabled, inInbox, refresh]);

  const current = enabled && queue?.agentId === engine.device.userId ? queue : null;
  const hasAccess = Boolean(current?.markets.length);
  useEffect(() => {
    if (!hasAccess) return;
    const controller = new AbortController();
    let busy = false;
    const check = async () => {
      if (busy || controller.signal.aborted) return;
      busy = true;
      try {
        const { alerts } = await supportAlerts(engine.api, controller.signal);
        for (const item of alerts) {
          const tag = supportTag(item.caseId);
          if (controller.signal.aborted) return;
          await showWakeNoticeOnce(engine.device.deviceId, tag, String(item.sequence), async () => {
            if (controller.signal.aborted || !getPrefs().notifications ||
                paused(engine.state.get().me?.notificationsPausedUntil ?? null, Date.now())) return;
            const focused = document.visibilityState === "visible" && document.hasFocus();
            if (focused && document.querySelector("[data-support-case]")?.getAttribute("data-support-case") === item.caseId) return;
            const title = uiText("workspace.supportInbox.title", { brand: "GriipBuddy" });
            const body = uiText("workspace.side_new_message");
            notify(title, body, tag, engine.store.name, "/griipbuddy-support");
            if (focused) engine.notice("info", title + " · " + body);
          });
        }
      } catch { /* A transient failure is retried without clearing the queue. */ }
      finally { busy = false; }
    };
    void check();
    const timer = window.setInterval(check, 5000);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [engine, hasAccess]);
  return {
    enabled,
    callsEnabled,
    queue: current,
    refresh,
    scopeUnavailable,
    refreshUnavailable,
    count: current?.cases.filter((item) => isUnreadForStaff(item, current.agentId)).length ?? 0,
  };
}

export type StaffSupport = ReturnType<typeof useStaffSupport>;
