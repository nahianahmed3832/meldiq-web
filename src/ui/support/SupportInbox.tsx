import { ArrowLeft, MessageSquareText, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useEngine } from "../../application/orbit";
import { useLanguage, useT, type MessageKey, type Translate } from "../../i18n";
import {
  downloadSupportAttachment,
  mergeSupportPage,
  SUPPORT_ATTACHMENT_LIMIT,
  supportAction,
  supportActionState,
  supportDetail,
  supportMediaAccept,
  supportMediaType,
  supportRead,
  uploadSupportAttachment,
  type SupportAction,
  type SupportActionEvent,
  type SupportAttachment,
  type SupportCase,
  type SupportDetail,
} from "../../sync/griipBuddySupport";
import type { StaffSupport } from "./useStaffSupport";
import { shortWhen } from "../format";
import { SupportCallControls } from "./SupportCallControls";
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

function customerName(t: Translate, entry: Pick<SupportCase, "customer" | "identity">) {
  return entry.customer?.displayName || identityName(t, entry.identity);
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toLocaleUpperCase();
}

type QueueFilter = "open" | "unread" | "all";

export function SupportInbox({ support, onExit }: { support: StaffSupport; onExit: () => void }) {
  const t = useT();
  const [market, setMarket] = useState("");
  const [filter, setFilter] = useState<QueueFilter>("open");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState<SupportCase | null>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const queue = support.queue;
  const keyword = search.trim().toLocaleLowerCase();
  const effectiveMarket = queue?.markets.includes(market) ? market : "";
  const queueUnavailable = support.scopeUnavailable || queue?.unavailableMarkets.some((id) => !effectiveMarket || id === effectiveMarket);
  const selected =
    !support.scopeUnavailable && active && queue?.markets.includes(active.marketId) ? (queue.cases.find((item) => item.id === active.id && item.marketId === active.marketId) ?? active) : null;
  const cases =
    queue?.cases
      .filter(
        (item) =>
          (!effectiveMarket || item.marketId === effectiveMarket) &&
          (filter === "unread" ? item.unread : filter === "all" || item.status !== "RESOLVED") &&
          (!keyword || [customerName(t, item), item.customer?.maskedContact, item.preview, ...(item.labels ?? [])].some((part) => part?.toLocaleLowerCase().includes(keyword))),
      )
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()) ?? [];

  return (
    <section className={`main ${styles.workspace}`} aria-label={supportTitle(t)} data-has-case={selected ? true : undefined}>
      <aside className={styles.queue} aria-labelledby="griip-support-heading">
        <header className={styles.queueHeader}>
          <div className={styles.heading}>
            <h1 id="griip-support-heading">{supportTitle(t)}</h1>
            <button type="button" className="icon-btn" aria-label={t("messaging.collection_refresh")} onClick={() => void support.refresh()}>
              <RefreshCw size={17} aria-hidden="true" />
            </button>
          </div>
          {queue?.markets.length ? (
            <>
              <input
                className="input"
                type="search"
                aria-label={t("workspace.supportInbox.searchConversations")}
                placeholder={t("workspace.supportInbox.searchConversations")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className={styles.filters} role="group" aria-label={t("workspace.supportInbox.conversations")}>
                <button type="button" className="btn" aria-pressed={filter === "open"} onClick={() => setFilter("open")}>
                  {t("workspace.discover_open_btn")}
                </button>
                <button type="button" className="btn" aria-pressed={filter === "unread"} onClick={() => setFilter("unread")}>
                  {t("workspace.supportInbox.unread")}
                </button>
                <button type="button" className="btn" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
                  {t("workspace.supportInbox.allConversations")}
                </button>
              </div>
            </>
          ) : null}
          {queue && queue.markets.length > 1 && (
            <label className={styles.market}>
              {t("workspace.supportInbox.market")}
              <select className="input" value={effectiveMarket} onChange={(event) => setMarket(event.target.value)}>
                <option value="">{t("workspace.supportInbox.allMarkets")}</option>
                {queue.markets.map((id) => (
                  <option key={id} value={id}>
                    {id.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
          )}
        </header>
        {queueUnavailable && (
          <p role="status" className={styles.queueNotice}>
            {t("errors.transport.serverFailure")}
          </p>
        )}
        {support.enabled !== false && !queue && !queueUnavailable && (
          <p role="status" className={styles.queueNotice}>
            {t("common.status.loading")}
          </p>
        )}
        {(support.enabled === false || queue?.markets.length === 0) && !queueUnavailable && (
          <div className={styles.queueNotice}>
            <p>{t("workspace.supportInbox.accessRequired")}</p>
            <button type="button" className="btn" onClick={onExit}>
              {t("nav_messages")}
            </button>
          </div>
        )}
        {queue?.markets.length && cases.length === 0 && !queueUnavailable ? <p className={styles.queueNotice}>{t("workspace.supportInbox.noConversations")}</p> : null}
        <ul className={styles.conversations}>
          {cases.map((item) => {
            const current = selected?.id === item.id && selected.marketId === item.marketId;
            const name = customerName(t, item);
            const updated = new Date(item.updatedAt);
            return (
              <li key={`${item.marketId}/${item.id}`}>
                <button ref={current ? activeButton : undefined} type="button" className={styles.conversation} aria-current={current || undefined} onClick={() => setActive(item)}>
                  <span className={styles.avatar} aria-hidden="true">
                    {initials(name)}
                  </span>
                  <span className={styles.rowContent}>
                    <strong>{name}</strong>
                    <span className={styles.preview}>{item.preview || t(statusLabel[item.status])}</span>
                    {item.labels?.length ? <small>{item.labels.slice(0, 3).join(" · ")}</small> : null}
                  </span>
                  <span className={styles.rowMeta}>
                    {Number.isFinite(updated.getTime()) && <time dateTime={updated.toISOString()}>{shortWhen(updated.getTime())}</time>}
                    {item.unread && <span title={t("workspace.supportInbox.unread")} aria-label={t("workspace.supportInbox.unread")} className={styles.unreadDot} />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
      {selected ? (
        <CaseView
          key={JSON.stringify([selected.marketId, selected.id])}
          entry={selected}
          agentId={queue?.agentId ?? ""}
          attachmentsEnabled={queue?.attachmentsEnabled === true}
          callsEnabled={support.callsEnabled}
          onBack={() => {
            const selectedButton = activeButton.current;
            setActive(null);
            void support.refresh();
            requestAnimationFrame(() => selectedButton?.focus());
          }}
          onChange={support.refresh}
        />
      ) : (
        <div className={styles.emptyThread}>
          <MessageSquareText size={32} aria-hidden="true" />
          <p>{t("workspace.supportInbox.selectConversation")}</p>
        </div>
      )}
    </section>
  );
}

function CaseAttachment({ entry, item }: { entry: SupportCase; item: SupportAttachment }) {
  const t = useT();
  const engine = useEngine();
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const [source, setSource] = useState("");
  const request = useRef<AbortController>(null);
  const url = useRef("");
  useEffect(
    () => () => {
      request.current?.abort();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  async function open() {
    const attempt = new AbortController();
    request.current?.abort();
    request.current = attempt;
    setState("loading");
    try {
      const blob = await downloadSupportAttachment(engine, entry.marketId, entry.id, item, attempt.signal);
      if (attempt.signal.aborted) return;
      url.current = URL.createObjectURL(blob);
      setSource(url.current);
      setState("idle");
    } catch {
      if (!attempt.signal.aborted) setState("failed");
    }
  }

  return (
    <div className={styles.attachment}>
      {source ? (
        item.contentType.startsWith("image/") ? (
          <img src={source} alt={item.name} />
        ) : (
          <video src={source} controls preload="metadata" aria-label={item.name} />
        )
      ) : (
        <button type="button" className="btn" disabled={state === "loading"} onClick={() => void open()}>
          {state === "loading" ? t("common.status.loading") : t("workspace.supportInbox.openAttachment", { name: item.name })}
        </button>
      )}
      {source && (
        <a href={source} download={item.name}>
          {t("workspace.supportInbox.downloadAttachment")}
        </a>
      )}
      {state === "failed" && (
        <p role="status" className="muted">
          {t("workspace.supportInbox.attachmentUnavailable")}
        </p>
      )}
    </div>
  );
}

function CaseView({
  entry,
  agentId,
  attachmentsEnabled,
  callsEnabled,
  onBack,
  onChange,
}: {
  entry: SupportCase;
  agentId: string;
  attachmentsEnabled: boolean;
  callsEnabled: boolean;
  onBack: () => void;
  onChange: () => Promise<void>;
}) {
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
  const [uploading, setUploading] = useState(false);
  const [attachmentDraft, setAttachmentDraft] = useState<{ file: File; id: string } | null>(null);
  const [labelsDraft, setLabelsDraft] = useState<string | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [assignTo, setAssignTo] = useState("");
  const inFlight = useRef(false);
  const timeline = useRef<HTMLOListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const uploadRequest = useRef<AbortController>(null);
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
      if (event.action === "reply" && event.attachmentId) setAttachmentDraft(null);
      if (event.action === "assign") setAssignTo("");
      if (event.action === "setLabels") setLabelsDraft(null);
      void onChange();
    },
    [onChange],
  );

  useEffect(() => {
    heading.current?.focus();
    return () => uploadRequest.current?.abort();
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
  const locked = Boolean(pending) || sending || uploading || Boolean(detail?.queuedActions);
  const canClaim = Boolean(detail && detail.status !== "RESOLVED" && detail.assigneeId === null);
  const assignedElsewhere = Boolean(detail?.assigneeId && detail.assigneeId !== agentId);
  const allowWorkflowAction = !locked && !assignedElsewhere;
  const allowCompose = Boolean(detail && !assignedElsewhere && (mode === "note" || detail.status !== "RESOLVED"));
  const canSend = Boolean(draft.trim() || (mode === "reply" && attachmentsEnabled && attachmentDraft));
  const name = customerName(t, detail ?? entry);
  const contact = (detail ?? entry).customer?.maskedContact;

  function selectAttachment(file: File) {
    if (!supportMediaType.safeParse(file.type).success || file.size === 0 || file.size > SUPPORT_ATTACHMENT_LIMIT) {
      setError(t("workspace.supportInbox.invalidAttachment"));
      return;
    }
    setError(null);
    setAttachmentDraft({ file, id: crypto.randomUUID() });
  }

  async function submitMessage() {
    if (!canSend || locked || !allowCompose || uploadRequest.current) return;
    const text = draft.trim();
    if (mode === "note") {
      act({ action: "note", text });
      return;
    }
    if (!attachmentsEnabled || !attachmentDraft) {
      act({ action: "reply", text });
      return;
    }
    const controller = new AbortController();
    uploadRequest.current = controller;
    setUploading(true);
    setError(null);
    try {
      await uploadSupportAttachment(engine, entry.marketId, entry.id, attachmentDraft.id, attachmentDraft.file, controller.signal);
      if (!controller.signal.aborted) act({ action: "reply", text, attachmentId: attachmentDraft.id });
    } catch {
      if (!controller.signal.aborted) setError(t("workspace.supportInbox.attachmentUploadFailed"));
    } finally {
      uploadRequest.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }

  function saveLabels() {
    const values = (labelsDraft ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const labels = [...new Map(values.map((value) => [value.toLowerCase(), value] as const)).values()];
    if (labels.length > 8 || labels.some((label) => Array.from(label).length > 32)) {
      setError(t("workspace.supportInbox.invalidLabels"));
      return;
    }
    act({ action: "setLabels", labels, expectedRevision: detail?.revision });
  }

  return (
    <div className={styles.thread}>
      <header className={styles.threadHeader}>
        <button type="button" className="icon-btn" aria-label={t("common.actions.back")} disabled={sending || uploading} onClick={onBack}>
          <ArrowLeft size={19} aria-hidden="true" />
        </button>
        <span className={styles.avatar} aria-hidden="true">
          {initials(name)}
        </span>
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {name}
          </h2>
          <p className="muted">{[contact, entry.marketId.toUpperCase(), channelName(t, entry.channel), t(statusLabel[detail?.status ?? entry.status])].filter(Boolean).join(" · ")}</p>
        </div>
      </header>
      {callsEnabled && detail && detail.assigneeId === agentId && detail.status !== "RESOLVED" && <SupportCallControls marketId={entry.marketId} caseId={entry.id} />}
      <div className={styles.threadContent}>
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
            <details className={styles.caseDetails}>
              <summary>{t("workspace.supportInbox.caseDetails")}</summary>
              <div className={styles.caseDetailsContent}>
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
                {detail.orderReference && <small>{[t("workspace.supportInbox.verifiedOrder"), detail.orderReference, detail.orderStatus].filter(Boolean).join(" · ")}</small>}
                {detail.labels && (
                  <form
                    className={styles.labels}
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (allowWorkflowAction && labelsDraft !== null) saveLabels();
                    }}
                  >
                    <label htmlFor="griip-support-labels">{t("workspace.supportInbox.staffLabels")}</label>
                    <div className={styles.labelList}>
                      {detail.labels.map((label) => (
                        <span key={label} className={styles.labelChip}>
                          {label}
                        </span>
                      ))}
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <input
                        id="griip-support-labels"
                        className="input grow"
                        value={labelsDraft ?? detail.labels.join(", ")}
                        placeholder={t("workspace.supportInbox.labelsPlaceholder")}
                        disabled={!allowWorkflowAction}
                        maxLength={272}
                        onChange={(event) => setLabelsDraft(event.target.value)}
                      />
                      <button type="submit" className="btn" disabled={!allowWorkflowAction || labelsDraft === null}>
                        {t("common.actions.save")}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </details>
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
              {detail.before && (
                <li className={styles.loadEarlier}>
                  <button type="button" className="btn" disabled={loadingEarlier} onClick={() => void loadEarlier(detail.before!)}>
                    {t(loadingEarlier ? "messaging.conv_restoring" : "messaging.interface.load_earlier_messages_33fd46b")}
                  </button>
                </li>
              )}
              {detail.messages.map((item) => (
                <li key={item.id} className={styles.message} data-kind={item.role === "SYSTEM" ? "system" : item.visibility === "INTERNAL" ? "internal" : item.role === "AGENT" ? "agent" : "customer"}>
                  <div className={styles.messageMeta}>
                    <strong>{item.role === "CUSTOMER" ? name : t(item.visibility === "INTERNAL" && item.role !== "SYSTEM" ? "workspace.supportInbox.internalNote" : roleLabel[item.role])}</strong>
                    <time dateTime={new Date(item.createdAt).toISOString()} style={{ fontSize: "0.75rem" }}>
                      {new Date(item.createdAt).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })}
                    </time>
                    {item.role === "AGENT" && item.visibility === "PUBLIC" && item.delivery && (
                      <small>
                        {t(
                          item.delivery === "delivered"
                            ? "messaging.interface.delivered_9061156"
                            : item.delivery === "bridged"
                              ? "messaging.interface.sent_c16bc82"
                              : "messaging.interface.queued_661ff40",
                        )}
                      </small>
                    )}
                  </div>
                  <div className={styles.bubble}>
                    {item.text && <div>{timelineText(t, item, detail.assignableStaff)}</div>}
                    {item.attachment && <CaseAttachment entry={entry} item={item.attachment} />}
                  </div>
                </li>
              ))}
            </ol>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitMessage();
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
              {!allowCompose && (
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <p role="status" className="muted">
                    {t(assignedElsewhere ? "workspace.supportInbox.replyAssigned" : "workspace.supportInbox.replyResolved")}
                  </p>
                  {detail.status === "RESOLVED" && allowWorkflowAction && (
                    <button type="button" className="btn" onClick={() => changeStatus("reopen")}>
                      {t("workspace.interface.reopen_a886d1d")}
                    </button>
                  )}
                </div>
              )}
              <textarea
                id="griip-support-message"
                className="input"
                rows={2}
                maxLength={2000}
                value={draft}
                disabled={locked || !allowCompose}
                onChange={(e) => setDrafts((current) => ({ ...current, [mode]: e.target.value }))}
              />
              <div className={styles.composeActions}>
                {mode === "reply" && attachmentsEnabled && (
                  <div className={styles.attachmentControls}>
                    <label htmlFor="griip-support-upload">{t("workspace.supportInbox.addAttachment")}</label>
                    <input
                      id="griip-support-upload"
                      type="file"
                      accept={supportMediaAccept}
                      disabled={locked || !allowCompose}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) selectAttachment(file);
                        event.target.value = "";
                      }}
                    />
                    {attachmentDraft && (
                      <div className={styles.selectedAttachment}>
                        <span>{attachmentDraft.file.name}</span>
                        <button type="button" className="btn" disabled={locked} onClick={() => setAttachmentDraft(null)}>
                          {t("common.actions.remove")}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <button type="submit" className="btn btn-primary" disabled={!canSend || locked || !allowCompose}>
                  {t(uploading ? "workspace.supportInbox.uploadingAttachment" : sending ? "common.status.loading" : mode === "note" ? "common.actions.save" : "messaging.send")}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
