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
  const observed = useRef(new Map<string, Map<string, { sequence: number; assignedHere: boolean }>>());
  const refresh = useCallback(async () => {
    if (!enabled || document.visibilityState === "hidden") return;
    request.current?.abort();
    const attempt = new AbortController();
    request.current = attempt;
    const revokeScope = () => {
      setScopeUnavailable(true);
      setRefreshUnavailable(false);
      setQueue(null);
      observed.current.clear();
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
                observed.current.delete(market);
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
      let hasNewMessage = false;
      for (const [index, result] of results.entries()) {
        if (result.status !== "fulfilled") continue;
        const market = scope.markets[index]!;
        const previous = observed.current.get(market);
        const positions = new Map(
          result.value.map((item) => [
            item.id,
            {
              sequence: item.customerSequence ?? 0,
              assignedHere: item.assigneeId === scope.agentId,
            },
          ]),
        );
        if (
          previous &&
          result.value.some((item) => {
            if (!isUnreadForStaff(item, scope.agentId)) return false;
            const visited = previous.get(item.id);
            return (item.customerSequence ?? 0) > (visited?.sequence ?? 0) || (item.assigneeId === scope.agentId && !visited?.assignedHere);
          })
        )
          hasNewMessage = true;
        observed.current.set(market, positions);
      }
      setRefreshUnavailable(false);
      setQueue((previous) => reconcileStaffQueue(previous, scope, results));
      if (hasNewMessage) engine.notice("info", [uiText("workspace.supportInbox.title", { brand: "GriipBuddy" }), uiText("workspace.interface.unread_messages_5b1aa06")].join(" · "));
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
    const notices = observed.current;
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
      notices.clear();
      window.clearInterval(interval);
      window.removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", reload);
    };
  }, [enabled, inInbox, refresh]);

  const current = enabled && queue?.agentId === engine.device.userId ? queue : null;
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
