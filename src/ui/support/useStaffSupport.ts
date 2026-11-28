import { useCallback, useEffect, useRef, useState } from "react";
import { useEngine, useOrbit } from "../../application/orbit";
import { text as uiText } from "../../i18n";
import { GRIIPBUDDY_SUPPORT_CALLS_FEATURE, GRIIPBUDDY_SUPPORT_FEATURE, supportCases, supportMarkets, type SupportCase } from "../../sync/griipBuddySupport";

const POLL_MS = 25_000;
const INBOX_POLL_MS = 6_000;
export const isUnreadForStaff = (item: SupportCase, agentId: string) => Boolean(item.unread && (!item.assigneeId || item.assigneeId === agentId));
type QueueState = {
  markets: string[];
  agentId: string;
  attachmentsEnabled?: boolean;
  cases: SupportCase[];
  unavailableMarkets: string[];
};

export function useStaffSupport(inInbox: boolean) {
  const engine = useEngine();
  const enabled = useOrbit((s) => s.server?.features.includes(GRIIPBUDDY_SUPPORT_FEATURE));
  const callsEnabled = useOrbit((s) => s.server?.features.includes(GRIIPBUDDY_SUPPORT_CALLS_FEATURE) === true);
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [scopeUnavailable, setScopeUnavailable] = useState(false);
  const request = useRef<AbortController | null>(null);
  const observed = useRef(new Map<string, Map<string, { sequence: number; assignedHere: boolean }>>());
  const refresh = useCallback(async () => {
    if (!enabled || document.visibilityState === "hidden") return;
    request.current?.abort();
    const attempt = new AbortController();
    request.current = attempt;
    try {
      const scope = await supportMarkets(engine, attempt.signal);
      const results = await Promise.allSettled(scope.markets.map((market) => supportCases(engine, market, attempt.signal)));
      if (attempt.signal.aborted) return;
      const cases = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
      const unavailableMarkets = scope.markets.filter((_, index) => results[index]?.status === "rejected");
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
      setScopeUnavailable(false);
      setQueue({ ...scope, cases, unavailableMarkets });
      if (hasNewMessage) engine.notice("info", [uiText("workspace.supportInbox.title", { brand: "GriipBuddy" }), uiText("workspace.interface.unread_messages_5b1aa06")].join(" · "));
    } catch {
      if (!attempt.signal.aborted) {
        setScopeUnavailable(true);
        setQueue((previous) => previous && { ...previous, cases: [], unavailableMarkets: previous.markets });
      }
    } finally {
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
    count: current?.cases.filter((item) => isUnreadForStaff(item, current.agentId)).length ?? 0,
  };
}

export type StaffSupport = ReturnType<typeof useStaffSupport>;
