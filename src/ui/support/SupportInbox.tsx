import { ArrowLeft, MessageSquareText, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useEngine } from "../../application/orbit";
import { useLanguage, useT, type MessageKey, type Translate } from "../../i18n";
import {
  mergeSupportPage,
  supportAction,
  supportActionState,
  supportDetail,
  supportRead,
  type SupportAction,
  type SupportActionEvent,
  type SupportCase,
  type SupportDetail,
} from "../../sync/griipBuddySupport";
import { Dialog } from "../components/Overlay";
import type { StaffSupport } from "./useStaffSupport";
import styles from "./SupportInbox.module.css";

export const supportTitle = (t: Translate) => t("workspace.supportInbox.title", { brand: "GriipBuddy" });
const statusLabel = { OPEN: "workspace.discover_open_btn", WAITING: "workspace.interface.pending_331551b", RESOLVED: "workspace.supportInbox.resolved" } as const;
const roleLabel = { CUSTOMER: "workspace.supportInbox.customer", AGENT: "workspace.supportInbox.staff", SYSTEM: "workspace.supportInbox.system" } as const;
const channelName = (t: Translate, channel: SupportCase["channel"]) => (channel === "whatsapp" ? "WhatsApp" : t("workspace.supportInbox.website"));
const identityName = (t: Translate, identity: SupportCase["identity"]) =>
  t(identity === "shopper" ? "workspace.supportInbox.signedInCustomer" : identity === "guest" ? "workspace.supportInbox.guestSession" : "workspace.supportInbox.customer");
const workflowLabels: ReadonlyMap<string, MessageKey> = new Map([
  ["assign", "workspace.supportInbox.assign"],
  ["claim", "workspace.supportInbox.claim"],
  ["waiting", statusLabel.WAITING],
  ["resolve", statusLabel.RESOLVED],
  ["reopen", "workspace.interface.reopen_a886d1d"],
] as const);

function timelineText(t: Translate, item: SupportDetail["messages"][number], staff: SupportDetail["assignableStaff"]) {
  if (item.role !== "SYSTEM") return item.text;
  const [action, actor, target] = item.text.split(" · ");
  const label = workflowLabels.get(action);
  if (!label) return item.text;
  const names = [actor, target].flatMap((id) => staff?.find((member) => member.id === id)?.name ?? []);
  return [t(label), ...names].join(" · ");
}

export function SupportInbox({ support, onClose }: { support: StaffSupport; onClose: () => void }) {
  const t = useT();
  const [market, setMarket] = useState("");
  const [active, setActive] = useState<SupportCase | null>(null);
  const queue = support.queue;
  const effectiveMarket = queue?.markets.includes(market) ? market : "";
  const cases =
    queue?.cases
      .filter((item) => !effectiveMarket || item.marketId === effectiveMarket)
      .sort(
        (a, b) =>
          Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || Number(Boolean(b.needsReply)) - Number(Boolean(a.needsReply)) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      ) ?? [];
  const queueUnavailable = support.scopeUnavailable || queue?.unavailableMarkets.some((id) => !effectiveMarket || id === effectiveMarket);
  const selected = !support.scopeUnavailable && active && queue?.markets.includes(active.marketId) ? active : null;

  return (
    <Dialog title={supportTitle(t)} onClose={onClose} wide>
      {selected ? (
        <CaseView
          key={JSON.stringify([selected.marketId, selected.id])}
          entry={selected}
          agentId={queue?.agentId ?? ""}
          onBack={() => {
            setActive(null);
            void support.refresh();
          }}
          onChange={support.refresh}
        />
      ) : (
        <div className="dialog-body">
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            <label htmlFor="griip-support-market">{t("workspace.supportInbox.market")}</label>
            <select id="griip-support-market" className="input grow" value={effectiveMarket} onChange={(e) => setMarket(e.target.value)}>
              <option value="">{t("workspace.supportInbox.allMarkets")}</option>
              {queue?.markets.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <button type="button" className="icon-btn" aria-label={t("messaging.collection_refresh")} onClick={() => void support.refresh()}>
              <RefreshCw size={17} />
            </button>
          </div>
          {queueUnavailable && (
            <p role="status" className="banner danger">
              {t("errors.transport.serverFailure")}
            </p>
          )}
          {!queue && !queueUnavailable && <p role="status">{t("common.status.loading")}</p>}
          {queue && cases.length === 0 && !queueUnavailable && <p className="muted">{t("workspace.home_empty")}</p>}
          {cases.map((item) => (
            <button type="button" className="list-row" key={JSON.stringify([item.marketId, item.id])} onClick={() => setActive(item)}>
              <MessageSquareText size={18} aria-hidden="true" />
              <span className="lines grow" style={{ minWidth: 0, textAlign: "start" }}>
                <strong className="ellipsis">{item.preview || supportTitle(t)}</strong>
                <small>{[item.marketId.toUpperCase(), channelName(t, item.channel), identityName(t, item.identity), t(statusLabel[item.status]), item.department].filter(Boolean).join(" · ")}</small>
              </span>
              <span className="lines">
                {item.unread && <strong>{t("workspace.interface.unread_messages_5b1aa06")}</strong>}
                {item.needsReply && <small>{t("workspace.supportInbox.needsReply")}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function CaseView({ entry, agentId, onBack, onChange }: { entry: SupportCase; agentId: string; onBack: () => void; onChange: () => Promise<void> }) {
  const t = useT();
  const language = useLanguage();
  const engine = useEngine();
  const [detail, setDetail] = useState<SupportDetail | null>(null);
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [drafts, setDrafts] = useState({ reply: "", note: "" });
  const draft = drafts[mode];
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [pending, setPending] = useState<SupportActionEvent | null>(null);
  const [queued, setQueued] = useState(false);
  const [sending, setSending] = useState(false);
  const [atLatest, setAtLatest] = useState(true);
  const [assignTo, setAssignTo] = useState("");
  const inFlight = useRef(false);
  const timeline = useRef<HTMLOListElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const seen = useRef("");
  const readThrough = useRef(0);
  const pinLatest = useRef(true);
  const prepend = useRef<{ height: number; first: string } | null>(null);

  const applyPage = useCallback((current: SupportDetail | null, next: SupportDetail, before?: number) => {
    const detail = mergeSupportPage(current, next, before);
    return detail.unread && detail.customerSequence !== undefined && detail.customerSequence <= readThrough.current ? { ...detail, unread: false } : detail;
  }, []);

  const complete = useCallback(
    (event: SupportActionEvent) => {
      setPending(null);
      setQueued(false);
      setError(null);
      if ("text" in event) setDrafts((current) => ({ ...current, [event.action]: "" }));
      if (event.action === "assign") setAssignTo("");
      void onChange();
    },
    [onChange],
  );

  useEffect(() => {
    back.current?.focus();
  }, []);

  useEffect(() => {
    let request: AbortController | undefined;
    const load = async () => {
      if (document.visibilityState === "hidden" || inFlight.current) return;
      request?.abort();
      const attempt = new AbortController();
      request = attempt;
      if (pending) {
        const result = await supportActionState(engine, entry.marketId, entry.id, pending.eventId, attempt.signal).catch(() => null);
        if (attempt.signal.aborted || inFlight.current) return;
        if (result?.state === "pending") setQueued(true);
        if (result?.state === "bridged") complete(pending);
        if (result?.state === "rejected") {
          setPending(null);
          setQueued(false);
          setError(t("workspace.supportInbox.actionRejected"));
          void onChange();
        }
      }
      try {
        const next = await supportDetail(engine, entry.marketId, entry.id, { signal: attempt.signal });
        if (attempt.signal.aborted || inFlight.current) return;
        setReadError(false);
        setDetail((current) => applyPage(current, next));
      } catch (cause) {
        if (attempt.signal.aborted) return;
        setReadError(true);
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
          setDetail(null);
          void onChange();
        }
      }
    };
    load();
    const interval = window.setInterval(load, 9000);
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [applyPage, complete, engine, entry.marketId, entry.id, onChange, pending, t]);

  const latestMessageId = detail?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const list = timeline.current;
    if (!list) return;
    if (prepend.current && detail?.messages[0]?.id === prepend.current.first) {
      list.scrollTop += list.scrollHeight - prepend.current.height;
    } else if (pinLatest.current) list.scrollTop = list.scrollHeight;
    prepend.current = null;
  }, [detail?.messages, latestMessageId]);

  useEffect(() => {
    if (!atLatest || !detail?.unread || document.visibilityState !== "visible") return;
    const message = detail.messages
      .slice()
      .reverse()
      .find((item) => item.role === "CUSTOMER" && item.visibility === "PUBLIC");
    if (!message || seen.current === message.id) return;
    seen.current = message.id;
    void supportRead(engine, entry.marketId, entry.id, message.id)
      .then(({ through }) => {
        readThrough.current = Math.max(readThrough.current, through);
        setDetail((current) => (current && (current.customerSequence ?? 0) <= through ? { ...current, unread: false } : current));
        void onChange();
      })
      .catch(() => {
        if (seen.current === message.id) seen.current = "";
      });
  }, [atLatest, detail, engine, entry.marketId, entry.id, onChange]);

  const loadEarlier = async (before: number) => {
    setError(null);
    setLoadingEarlier(true);
    try {
      const page = await supportDetail(engine, entry.marketId, entry.id, { before });
      const first = page.messages[0]?.id;
      if (first && timeline.current) prepend.current = { first, height: timeline.current.scrollHeight };
      setDetail((current) => current && applyPage(current, page, before));
    } catch {
      setError(t("workspace.interface.couldn_t_load_earlier_messages_try_again_69b7e2e"));
    } finally {
      setLoadingEarlier(false);
    }
  };

  const send = async (event: SupportActionEvent) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setPending(event);
    setError(null);
    try {
      const next = await supportAction(engine, entry.marketId, entry.id, event);
      setDetail((current) => applyPage(current, next));
      setReadError(false);
      complete(event);
    } catch (cause) {
      if (cause instanceof ApiError && !cause.isTransient && cause.code !== "decode") {
        setPending(null);
        setQueued(false);
        setError(cause.message);
        if ([401, 403, 404].includes(cause.status)) setDetail(null);
        void onChange();
      } else {
        setError(t("workspace.supportInbox.actionUnconfirmed"));
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const act = (value: SupportAction) => void send({ ...value, eventId: crypto.randomUUID() });
  const changeStatus = (action: "waiting" | "resolve" | "reopen") => act({ action, expectedRevision: detail?.revision });
  const locked = Boolean(pending) || sending || Boolean(detail?.queuedActions);
  const canClaim = detail?.status !== "RESOLVED" && detail?.assigneeId === null;
  const assignedElsewhere = detail?.assigneeId && detail.assigneeId !== agentId;
  const allowWorkflowAction = !locked && !assignedElsewhere;
  const allowCompose = !assignedElsewhere && (mode === "note" || detail?.status !== "RESOLVED");

  return (
    <div className="dialog-body" style={{ gap: 12, minWidth: 0 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <button ref={back} type="button" className="btn" disabled={sending} onClick={onBack}>
          <ArrowLeft size={16} /> {t("common.actions.back")}
        </button>
        <small>
          {entry.marketId.toUpperCase()} · {channelName(t, entry.channel)} · {identityName(t, detail?.identity ?? entry.identity)}
          {detail && ` · ${t(statusLabel[detail.status])}`}
        </small>
      </div>
      {readError && (
        <p role="status" className="banner danger">
          {t("calls.reconnecting")}
        </p>
      )}
      {error && (
        <p role="alert" className="banner danger">
          {error}
        </p>
      )}
      {pending && !sending && (
        <button type="button" className="btn btn-primary" onClick={() => void send(pending)}>
          {t("workspace.supportInbox.retrySameAction")}
        </button>
      )}
      {(queued || Boolean(detail?.queuedActions)) && (
        <p role="status" className="banner">
          {t("workspace.supportInbox.bridgeQueued")}
        </p>
      )}
      {!detail && !readError && <p role="status">{t("common.status.loading")}</p>}
      {detail && (
        <>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            {canClaim && (
              <button type="button" className="btn" disabled={!allowWorkflowAction} onClick={() => act({ action: "claim" })}>
                {t("workspace.supportInbox.claim")}
              </button>
            )}
            <small>
              {t(detail.assigneeId === agentId ? "workspace.supportInbox.assignedToYou" : detail.assigneeId ? "workspace.supportInbox.assigned" : "workspace.supportInbox.unassigned")}
              {assignedElsewhere && detail.assigneeName && ` · ${detail.assigneeName}`}
            </small>
            {detail.status === "RESOLVED" ? (
              <button type="button" className="btn" disabled={!allowWorkflowAction} onClick={() => changeStatus("reopen")}>
                {t("workspace.interface.reopen_a886d1d")}
              </button>
            ) : (
              <>
                {detail.status !== "WAITING" && (
                  <button type="button" className="btn" disabled={!allowWorkflowAction} onClick={() => changeStatus("waiting")}>
                    {t("workspace.supportInbox.markWaiting")}
                  </button>
                )}
                <button type="button" className="btn" disabled={!allowWorkflowAction} onClick={() => changeStatus("resolve")}>
                  {t("workspace.supportInbox.resolve")}
                </button>
              </>
            )}
          </div>
          {!assignedElsewhere && detail.status !== "RESOLVED" && detail.assignableStaff?.some((staff) => staff.id !== agentId) && (
            <form
              className="row"
              style={{ gap: 8, flexWrap: "wrap" }}
              onSubmit={(event) => {
                event.preventDefault();
                if (assignTo && !locked) act({ action: "assign", assignTo, expectedRevision: detail.revision });
              }}
            >
              <label htmlFor="griip-support-assignee">{t("workspace.supportInbox.assignTo")}</label>
              <select id="griip-support-assignee" className="input grow" value={assignTo} disabled={locked} onChange={(event) => setAssignTo(event.target.value)}>
                <option value="">{t("workspace.supportInbox.staff")}</option>
                {detail.assignableStaff
                  .filter((staff) => staff.id !== agentId)
                  .map((staff) => (
                    <option key={staff.id} value={staff.id}>
                      {staff.name}
                    </option>
                  ))}
              </select>
              <button type="submit" className="btn" disabled={!assignTo || locked}>
                {t("workspace.supportInbox.assign")}
              </button>
            </form>
          )}
          {detail.productName && (
            <small>
              {t("workspace.supportInbox.verifiedProduct")} · {detail.productName}
            </small>
          )}
          {detail.orderReference && (
            <small>
              {t("workspace.supportInbox.verifiedOrder")} {detail.orderReference}
            </small>
          )}
          {detail.before && (
            <button type="button" className="btn" disabled={loadingEarlier} onClick={() => void loadEarlier(detail.before!)}>
              {t(loadingEarlier ? "messaging.conv_restoring" : "messaging.interface.load_earlier_messages_33fd46b")}
            </button>
          )}
          <ol
            ref={timeline}
            tabIndex={0}
            aria-label={supportTitle(t)}
            aria-live={loadingEarlier ? "off" : "polite"}
            aria-relevant="additions"
            className={styles.timeline}
            onScroll={(event) => {
              const list = event.currentTarget;
              pinLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 28;
              setAtLatest(pinLatest.current);
            }}
          >
            {detail.messages.map((item) => (
              <li key={item.id} className={item.visibility === "INTERNAL" ? "banner" : undefined} style={{ display: "block", minWidth: 0, padding: "8px 10px" }}>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <strong>{t(item.visibility === "INTERNAL" && item.role !== "SYSTEM" ? "workspace.supportInbox.internalNote" : roleLabel[item.role])}</strong>
                  <time dateTime={new Date(item.createdAt).toISOString()} style={{ fontSize: "0.75rem" }}>
                    {new Date(item.createdAt).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                  {item.role === "AGENT" && item.visibility === "PUBLIC" && item.delivery && item.delivery !== "accepted" && (
                    <small>{t(item.delivery === "delivered" ? "messaging.interface.delivered_9061156" : "messaging.interface.sent_c16bc82")}</small>
                  )}
                </div>
                <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{timelineText(t, item, detail.assignableStaff)}</div>
              </li>
            ))}
          </ol>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && !locked && allowCompose) act({ action: mode, text: draft.trim() });
            }}
            className={styles.composer}
          >
            <div role="group" aria-label={t("messaging.reply")} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button type="button" className={mode === "reply" ? "btn btn-primary" : "btn"} aria-pressed={mode === "reply"} disabled={locked} onClick={() => setMode("reply")}>
                {t("workspace.supportInbox.replyToCustomer")}
              </button>
              <button type="button" className={mode === "note" ? "btn btn-primary" : "btn"} aria-pressed={mode === "note"} disabled={locked} onClick={() => setMode("note")}>
                {t("workspace.supportInbox.internalNote")}
              </button>
            </div>
            <label htmlFor="griip-support-message">{t(mode === "note" ? "workspace.supportInbox.internalNote" : "workspace.supportInbox.replyToCustomer")}</label>
            <textarea
              id="griip-support-message"
              className="input"
              rows={2}
              maxLength={2000}
              value={draft}
              disabled={locked || !allowCompose}
              onChange={(e) => setDrafts((current) => ({ ...current, [mode]: e.target.value }))}
            />
            <button type="submit" className="btn btn-primary" disabled={!draft.trim() || locked || !allowCompose}>
              {t(sending ? "common.status.loading" : mode === "note" ? "common.actions.save" : "messaging.send")}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
