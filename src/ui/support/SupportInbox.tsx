import { ArrowLeft, Download, Ellipsis, MessageSquareText, Mic, Paperclip, RefreshCw, Search, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useEngine } from "../../application/orbit";
import { useT, type MessageKey, type Translate } from "../../i18n";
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
  type SupportMarkers,
} from "../../sync/griipBuddySupport";
import { baseMime, voiceFileName, voiceMime } from "../../sync/voice";
import type { StaffSupport } from "./useStaffSupport";
import { VoiceBar } from "../chat/VoiceBar";
import { Avatar } from "../components/Avatar";
import { Menu, useMenu, type MenuEntry } from "../components/Overlay";
import { clock, dayLabel, sameDay, shortWhen } from "../format";
import { Icon } from "../icons/Icon";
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
  ["setMarkers", "workspace.supportInbox.team.markers"],
  ["setLabels", "workspace.supportInbox.staffLabels"],
  ["claim", "workspace.supportInbox.claim"],
  ["waiting", statusLabel.WAITING],
  ["resolve", statusLabel.RESOLVED],
  ["reopen", "workspace.interface.reopen_a886d1d"],
] as const);

function staffReplyAuthor(item?: SupportDetail["messages"][number]) {
  return item?.role === "AGENT" && item.visibility === "PUBLIC" ? item.authorName : undefined;
}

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

function customerTone(id: string) {
  return Number.parseInt(id.slice(0, 2), 16) || 0;
}

const folderFilters = ["followUp", "mine", "done", "spam", "flagged", "trash"] as const;
type QueueFilter = "open" | "unread" | "all" | typeof folderFilters[number];
const leads = ["intake", "interested", "qualified", "converted", "lost"] as const;
const orderStages = ["placed", "accepted", "processing", "shipped", "delivered", "cancelled", "returned"] as const;
export function matchesQueue(item: SupportCase, filter: QueueFilter, agentId?: string) {
  const folder = item.markers?.folder ?? "inbox";
  if (filter === "spam" || filter === "trash") return folder === filter;
  if (folder === "trash" || folder === "spam") return false;
  if (filter === "all") return true;
  if (filter === "done") return folder === "done" || item.status === "RESOLVED";
  if (filter === "followUp") return item.markers?.followUp;
  if (filter === "flagged") return item.markers?.flagged;
  if (folder === "done" || item.status === "RESOLVED") return false;
  if (filter === "mine") return item.assigneeId === agentId;
  return filter === "open" || item.unread;
}
function markerLabels(t: Translate, item: SupportCase) {
  const m = item.markers;
  return [
    m?.followUp && "★ " + t("workspace.supportInbox.team.followUp"),
    m?.flagged && "⚑ " + t("workspace.supportInbox.team.flagged"),
    m?.folder && m.folder !== "inbox" && t(`workspace.supportInbox.team.${m.folder}`),
    m?.lead && t(`workspace.supportInbox.team.${m.lead}`),
    m?.order && t(`workspace.supportInbox.team.${m.order}`),
  ].filter((value): value is string => Boolean(value));
}
const PROFILE_ONLY_QUERY = "(max-width: 920px)";
const BD_DEV_MARKET = "bd-dev";
const marketLabel = (marketId: string) => (marketId === BD_DEV_MARKET ? "BD · Dev" : marketId.toUpperCase());
const customerGroup = (item: SupportCase) => JSON.stringify([item.marketId, item.customerProfileId ? "profile" : "case", item.customerProfileId ?? item.id]);
const attachmentAllowed = (type: string, files: boolean, voiceNotes: boolean, scoped: boolean) =>
  supportMediaType.safeParse(type).success && (type.startsWith("audio/") ? voiceNotes : files && (type !== "application/pdf" || scoped));
type AttachmentDraft = { file: File; id: string };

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
  const queueUnavailable = support.scopeUnavailable || support.refreshUnavailable || queue?.unavailableMarkets.some((id) => !effectiveMarket || id === effectiveMarket);
  const selected =
    !support.scopeUnavailable && active && queue?.markets.includes(active.marketId) ? (queue.cases.find((item) => item.id === active.id && item.marketId === active.marketId) ?? active) : null;
  const selectedTextOnly = selected !== null && queue?.textOnlyMarkets?.includes(selected.marketId) === true;
  const scoped = queue?.marketCapabilities !== undefined;
  const marketCapabilities = selected && queue?.marketCapabilities?.[selected.marketId];
  const selectedGroup = selected && customerGroup(selected);
  const cases =
    queue?.cases
      .filter(
        (item) =>
          (!effectiveMarket || item.marketId === effectiveMarket) &&
          matchesQueue(item, filter, queue.agentId) &&
          (!keyword ||
            [customerName(t, item), item.assigneeName, ...markerLabels(t, item), item.customer?.maskedContact, item.issueId, item.lastMessage?.text ?? item.preview, ...(item.labels ?? [])].some((part) => part?.toLocaleLowerCase().includes(keyword))),
      )
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()) ?? [];
  const customers = new Map<string, SupportCase[]>();
  for (const item of cases) {
    const key = customerGroup(item);
    const issues = customers.get(key) ?? [];
    issues.push(item);
    customers.set(key, issues);
  }
  const relatedIssues = selected ? (queue?.cases ?? [])
    .filter(item => customerGroup(item) === selectedGroup)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()) : [];

  return (
    <section className={`main ${styles.workspace}`} aria-label={supportTitle(t)} data-has-case={selected ? true : undefined} data-support-case={selected?.id}>
      <aside className={`sidebar ${styles.queue}`} aria-labelledby="griip-support-heading">
        <header className={styles.queueHeader}>
          <div className={styles.heading}>
            <h1 id="griip-support-heading" className="side-title">
              {supportTitle(t)}
            </h1>
            <button type="button" className="icon-btn" aria-label={t("messaging.collection_refresh")} onClick={() => void support.refresh()}>
              <RefreshCw size={17} aria-hidden="true" />
            </button>
          </div>
          {queue?.markets.length ? (
            <>
              <div className={styles.listSearch}>
                <Search size={16} aria-hidden="true" />
                <input
                  className="input"
                  type="search"
                  aria-label={t("workspace.supportInbox.searchConversations")}
                  placeholder={t("workspace.supportInbox.searchConversations")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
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
                <select className={"input " + styles.folderFilter} aria-label={t("workspace.supportInbox.team.folder")}
                  value={folderFilters.find((key) => key === filter) ?? ""}
                  onChange={(event) => setFilter((event.target.value || "open") as QueueFilter)}>
                  <option value="">{t("workspace.supportInbox.team.folder")}</option>
                  {folderFilters.map((key) => <option key={key} value={key}>{t(`workspace.supportInbox.team.${key}`)}</option>)}
                </select>
              </div>
            </>
          ) : null}
          {queue && (queue.markets.length > 1 || queue.markets.includes(BD_DEV_MARKET)) && (
            <label className={styles.market}>
              {t("workspace.supportInbox.market")}
              <select className="input" value={effectiveMarket} onChange={(event) => setMarket(event.target.value)}>
                <option value="">{t("workspace.supportInbox.allMarkets")}</option>
                {queue.markets.map((id) => (
                  <option key={id} value={id}>
                    {marketLabel(id)}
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
          {Array.from(customers, ([key, issues]) => {
            const item = issues[0];
            const current = key === selectedGroup;
            const name = customerName(t, item);
            const updated = new Date(item.updatedAt);
            const preview = item.lastMessage?.text || item.preview || t(statusLabel[item.status]);
            const owners = [...new Set(issues.flatMap((issue) => issue.assigneeName ? [issue.assigneeName] : []))].join(", ");
            const badges = [...new Set(issues.flatMap((issue) => markerLabels(t, issue)))];
            const labels = [item.marketId === BD_DEV_MARKET && marketLabel(item.marketId), ...(item.labels?.slice(0, 3) ?? [])].filter(Boolean);
            return (
              <li key={key}>
                <button ref={current ? activeButton : undefined} type="button" className={styles.conversation} aria-current={current || undefined} onClick={() => setActive(current && selected && issues.some(issue => issue.id === selected.id) ? selected : item)}>
                  <Avatar name={name} colorIndex={customerTone(item.id)} size={37} decorative />
                  <span className={styles.rowContent}>
                    <strong>{name}</strong>
                    <span className={styles.preview}>{item.lastMessage?.role === "AGENT" ? `${t(roleLabel.AGENT)}: ${preview}` : preview}</span>
                    {owners && <small className={styles.owner} title={owners}>{t("workspace.supportInbox.team.owner")} · {owners}</small>}
                    {badges.length > 0 && <span className={styles.badges}>{badges.map((badge) => <span key={badge}>{badge}</span>)}</span>}
                    {labels.length ? <small>{labels.join(" · ")}</small> : null}
                  </span>
                  <span className={styles.rowMeta}>
                    {Number.isFinite(updated.getTime()) && <time dateTime={updated.toISOString()}>{shortWhen(updated.getTime())}</time>}
                    {issues.some(issue => issue.unread) && <span title={t("workspace.supportInbox.unread")} aria-label={t("workspace.supportInbox.unread")} className={styles.unreadDot} />}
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
          relatedIssues={relatedIssues}
          onIssue={setActive}
          scoped={scoped}
          replyEnabled={scoped ? marketCapabilities?.reply === true : true}
          manageEnabled={scoped ? marketCapabilities?.manage === true : true}
          attachmentsEnabled={scoped ? marketCapabilities?.files === true : queue?.attachmentsEnabled === true && !selectedTextOnly}
          voiceNotesEnabled={scoped && marketCapabilities?.voiceNotes === true}
          audioCall={scoped ? marketCapabilities?.audioCall === true : support.callsEnabled && !selectedTextOnly}
          videoCall={scoped ? marketCapabilities?.videoCall === true : support.callsEnabled && !selectedTextOnly}
          screenShare={scoped && marketCapabilities?.screenShare === true}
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

function CaseAttachment({ entry, item, onMediaLoad }: { entry: SupportCase; item: SupportAttachment; onMediaLoad: () => void }) {
  const t = useT();
  const engine = useEngine();
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const [source, setSource] = useState("");
  const request = useRef<AbortController>(null);
  const url = useRef("");
  const root = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const image = item.contentType.startsWith("image/");
  const audio = item.contentType.startsWith("audio/");
  const [retry, setRetry] = useState(0);
  const {marketId, id: caseId} = entry;
  const {id, name, contentType, size} = item;
  useEffect(() => {
    const attempt = new AbortController();
    request.current = attempt;
    let started = false;
    setSource("");
    setState("idle");
    async function load() {
      if (started || attempt.signal.aborted) return;
      started = true;
      setState("loading");
      try {
        const blob = await downloadSupportAttachment(engine, marketId, caseId, {id,name,contentType,size}, attempt.signal);
        if (attempt.signal.aborted) return;
        url.current = URL.createObjectURL(blob);
        setSource(url.current);
        setState("idle");
      } catch {
        if (!attempt.signal.aborted) setState("failed");
      }
    }
    let observer: IntersectionObserver | undefined;
    if (retry || ((image || audio) && typeof IntersectionObserver === "undefined")) void load();
    else if ((image || audio) && root.current) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) { observer?.disconnect(); void load(); }
      }, { root: root.current.closest("ol"), rootMargin: "400px" });
      observer.observe(root.current);
    }
    return () => {
      observer?.disconnect();
      attempt.abort();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = "";
    };
  }, [engine, marketId, caseId, id, name, contentType, size, image, audio, retry]);

  const openLabel = t("workspace.supportInbox.openAttachment", { name });
  const saveLabel = t("workspace.supportInbox.downloadAttachment");
  return (
    <div ref={root} className={styles.attachment}>
      {source && image && state !== "failed" && <>
        <button type="button" className={styles.photo} onClick={() => viewer.current?.showModal()} aria-label={openLabel}>
          <img src={source} alt={name} onError={() => setState("failed")} onLoad={onMediaLoad} />
        </button>
        <dialog className={styles.viewer} ref={viewer} onClick={e => { if (e.target === e.currentTarget) viewer.current?.close(); }}>
          <img src={source} alt={name} />
          <button type="button" aria-label={t("common.actions.close")} onClick={() => viewer.current?.close()}><X size={22}/></button>
        </dialog>
      </>}
      {source && contentType.startsWith("video/") && <video src={source} controls playsInline preload="metadata" aria-label={name} />}
      {source && audio && <audio src={source} controls preload="metadata" aria-label={name} />}
      {!source && (image || audio) && state !== "failed" && <div className={styles.mediaLoading} aria-busy="true">{t("common.status.loading")}</div>}
      {((!source && !image && !audio) || state === "failed") && (
        <button type="button" className="btn" disabled={state === "loading"} onClick={() => setRetry(n => n + 1)}>
          {state === "loading" ? t("common.status.loading") : openLabel}
        </button>
      )}
      {source && <a className={image && state !== "failed" ? styles.saveImage : undefined} href={source} download={name} title={saveLabel} aria-label={saveLabel}>
        {image && state !== "failed" ? <Download size={18}/> : saveLabel}
      </a>}
      {state === "failed" && <p role="status" className="muted">{t("workspace.supportInbox.attachmentUnavailable")}</p>}
    </div>
  );
}

function CaseView({
  entry,
  agentId,
  relatedIssues,
  onIssue,
  scoped,
  replyEnabled,
  manageEnabled,
  attachmentsEnabled,
  voiceNotesEnabled,
  audioCall,
  videoCall,
  screenShare,
  onBack,
  onChange,
}: {
  entry: SupportCase;
  agentId: string;
  relatedIssues: SupportCase[];
  onIssue: (item: SupportCase) => void;
  scoped: boolean;
  replyEnabled: boolean;
  manageEnabled: boolean;
  attachmentsEnabled: boolean;
  voiceNotesEnabled: boolean;
  audioCall: boolean;
  videoCall: boolean;
  screenShare: boolean;
  onBack: () => void;
  onChange: () => Promise<void>;
}) {
  const t = useT();
  const engine = useEngine();
  const menu = useMenu();
  const [detail, setDetail] = useState<SupportDetail | null>(null);
  const [profileOpen, setProfileOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1120px)").matches);
  const [profileOnlyWidth, setProfileOnlyWidth] = useState(() => typeof window !== "undefined" && window.matchMedia(PROFILE_ONLY_QUERY).matches);
  const [callToolbar, setCallToolbar] = useState<HTMLDivElement | null>(null);
  const [messageQuery, setMessageQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocus, setSearchFocus] = useState<string | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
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
  const [attachmentDraft, setAttachmentDraft] = useState<AttachmentDraft | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [labelsDraft, setLabelsDraft] = useState<string | null>(null);
  const [assignTo, setAssignTo] = useState("");
  const inFlight = useRef(false);
  const timeline = useRef<HTMLOListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const profileToggle = useRef<HTMLButtonElement>(null);
  const profileClose = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const uploadRequest = useRef<AbortController>(null);
  const seen = useRef("");
  const readThrough = useRef(0);
  const pinLatest = useRef(true);
  const prepend = useRef<{ height: number; first: string } | null>(null);
  const threadHidden = profileOpen && profileOnlyWidth;

  useEffect(() => {
    const query = window.matchMedia(PROFILE_ONLY_QUERY);
    const update = () => setProfileOnlyWidth(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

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
    const interval = window.setInterval(load, 5000);
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [applyPage, complete, engine, entry.marketId, entry.id, onChange, pending, refreshVersion, t]);

  const latestMessageId = detail?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const list = timeline.current;
    if (threadHidden || !list) return;
    if (prepend.current && detail?.messages[0]?.id === prepend.current.first) {
      list.scrollTop += list.scrollHeight - prepend.current.height;
    } else if (pinLatest.current) list.scrollTop = list.scrollHeight;
    prepend.current = null;
  }, [detail?.messages, latestMessageId, threadHidden]);

  const detailReady = detail !== null;
  useLayoutEffect(() => {
    const input = messageInput.current;
    if (threadHidden || !detailReady || !input) return;
    input.style.height = "0px";
    input.style.height = `${input.scrollHeight}px`;
  }, [draft, detailReady, threadHidden]);

  useEffect(() => {
    const list = timeline.current;
    if (threadHidden || !list || !detail?.unread) return;
    const message = detail.messages
      .slice()
      .reverse()
      .find((item) => item.role === "CUSTOMER" && item.visibility === "PUBLIC");
    if (!message) return;
    const row = Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]")).find((item) => item.dataset.messageId === message.id);
    if (!row) return;
    const markIfVisible = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus() || !list.getClientRects().length || seen.current === message.id) return;
      const visible = list.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const overlap = Math.min(bounds.bottom, visible.bottom, window.innerHeight) - Math.max(bounds.top, visible.top, 0);
      if (overlap < Math.min(24, bounds.height) || bounds.height <= 0 || bounds.right <= 0 || bounds.left >= window.innerWidth) return;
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
    };
    let timer: number;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(markIfVisible, 450);
    };
    schedule();
    list.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      window.clearTimeout(timer);
      list.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [detail, engine, entry.marketId, entry.id, onChange, threadHidden]);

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
  const sharedInbox = entry.marketId === "bd" && detail?.markers !== undefined;
  const allowWorkflowAction = manageEnabled && !locked && !assignedElsewhere;
  const allowTeamAction = manageEnabled && !locked && (sharedInbox || !assignedElsewhere);
  const markers = detail?.markers;
  const setMarkers = (patch: SupportMarkers) => {
    if (!sharedInbox || !allowTeamAction || !markers || detail?.revision === undefined) return;
    act({ action: "setMarkers", markers: { ...markers, ...patch }, expectedRevision: detail.revision });
  };
  const modeEnabled = mode === "reply" ? replyEnabled : manageEnabled;
  const allowCompose = Boolean(detail && modeEnabled && (sharedInbox || !assignedElsewhere) && (mode === "note" || detail.status !== "RESOLVED"));
  const canSend = Boolean(draft.trim() || (mode === "reply" && attachmentDraft));
  const voiceSupported = voiceNotesEnabled && typeof window !== "undefined" && window.isSecureContext
    && typeof navigator.mediaDevices?.getUserMedia === "function" && Boolean(voiceMime());
  const showVoice = voiceOpen && mode === "reply" && voiceSupported && allowCompose && !(profileOnlyWidth && profileOpen);
  if (voiceOpen && !showVoice) setVoiceOpen(false);
  const fileAccept = scoped ? supportMediaAccept + ",application/pdf" : supportMediaAccept;
  const name = customerName(t, detail ?? entry);
  const contact = (detail ?? entry).customer?.maskedContact;
  const issueId = detail?.issueId ?? entry.issueId;
  const headingDetails = entry.marketId === BD_DEV_MARKET
    ? [marketLabel(entry.marketId), issueId, contact || channelName(t, entry.channel)]
    : [issueId, contact || [marketLabel(entry.marketId), channelName(t, entry.channel)].join(" · ")];
  const color = customerTone(entry.id);
  const keyword = messageQuery.trim().toLocaleLowerCase();
  const matches = keyword ? (detail?.messages.filter((item) => [item.text, item.attachment?.name].some((value) => value?.toLocaleLowerCase().includes(keyword))) ?? []) : [];
  const matchIds = new Set(matches.map(({ id }) => id));
  const caseActions: MenuEntry[] = [
    {
      label: t("messaging.collection_refresh"),
      icon: <RefreshCw size={16} />,
      onSelect: () => {
        setRefreshVersion((current) => current + 1);
        void onChange();
      },
    },
  ];
  if (sharedInbox && markers && manageEnabled) {
    const folder = markers.folder ?? "inbox";
    caseActions.push(
      { label: t("workspace.supportInbox.team.markers") + " · " + t("workspace.supportInbox.assign"), onSelect: () => {
        setProfileOpen(true);
        requestAnimationFrame(() => document.getElementById("team-lead")?.focus());
      } },
      { label: "★ " + t(markers.followUp ? "workspace.supportInbox.team.removeFollowUp" : "workspace.supportInbox.team.followUp"),
        disabled: !allowTeamAction, onSelect: () => setMarkers({ followUp: !markers.followUp }) },
      { label: t(markers.flagged ? "workspace.supportInbox.team.unflag" : "workspace.supportInbox.team.flag"),
        disabled: !allowTeamAction, onSelect: () => setMarkers({ flagged: !markers.flagged }) },
    );
    if (folder !== "inbox") caseActions.push({ label: t("workspace.supportInbox.team.restore"), disabled: !allowTeamAction, onSelect: () => setMarkers({ folder: "inbox" }) });
    if (folder !== "done") caseActions.push({ label: t("workspace.supportInbox.team.moveDone"), disabled: !allowTeamAction, onSelect: () => setMarkers({ folder: "done" }) });
    if (folder !== "spam") caseActions.push({ label: t("workspace.supportInbox.team.moveSpam"), disabled: !allowTeamAction, onSelect: () => setMarkers({ folder: "spam" }) });
    if (folder !== "trash") caseActions.push({ label: t("workspace.supportInbox.team.moveTrash"), disabled: !allowTeamAction, onSelect: () => setMarkers({ folder: "trash" }) });
  }
  if (canClaim) caseActions.push({ label: t("workspace.supportInbox.claim"), disabled: !allowWorkflowAction, onSelect: () => act({ action: "claim" }) });
  if (detail?.status === "RESOLVED") {
    caseActions.push({ label: t("workspace.interface.reopen_a886d1d"), disabled: !allowWorkflowAction, onSelect: () => changeStatus("reopen") });
  } else if (detail) {
    if (detail.status !== "WAITING") caseActions.push({ label: t("workspace.supportInbox.markWaiting"), disabled: !allowWorkflowAction, onSelect: () => changeStatus("waiting") });
    caseActions.push({ label: t("workspace.supportInbox.resolve"), disabled: !allowWorkflowAction, onSelect: () => changeStatus("resolve") });
  }

  function jumpToMatch(direction: 1 | -1) {
    if (!matches.length) return;
    const currentIndex = matches.findIndex(({ id }) => id === searchFocus);
    const index = currentIndex === -1 && direction === -1 ? matches.length - 1 : (currentIndex + direction + matches.length) % matches.length;
    const match = matches[index].id;
    setSearchFocus(match);
    pinLatest.current = false;
    [...(timeline.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [])].find((row) => row.dataset.messageId === match)?.scrollIntoView({ block: "center" });
  }

  function toggleProfile() {
    if (profileOpen) {
      closeProfile();
      return;
    }
    setProfileOpen(true);
    if (profileOnlyWidth) requestAnimationFrame(() => profileClose.current?.focus());
  }

  function closeProfile() {
    setProfileOpen(false);
    requestAnimationFrame(() => profileToggle.current?.focus());
  }

  function selectAttachment(file: File) {
    if (!attachmentAllowed(file.type, attachmentsEnabled, voiceNotesEnabled, scoped) || file.size < 12 || file.size > SUPPORT_ATTACHMENT_LIMIT) {
      setError(t("workspace.supportInbox.invalidAttachment"));
      return null;
    }
    setError(null);
    const selected = { file, id: crypto.randomUUID() };
    setAttachmentDraft(selected);
    return selected;
  }

  async function submitMessage(media = attachmentDraft) {
    if ((!draft.trim() && !media) || locked || !allowCompose || uploadRequest.current) return;
    const text = draft.trim();
    if (mode === "note") {
      act({ action: "note", text });
      return;
    }
    if (!media) {
      act({ action: "reply", text });
      return;
    }
    if (!attachmentAllowed(media.file.type, attachmentsEnabled, voiceNotesEnabled, scoped)) {
      setError(t("workspace.supportInbox.invalidAttachment"));
      return;
    }
    const controller = new AbortController();
    uploadRequest.current = controller;
    setUploading(true);
    setError(null);
    try {
      const uploaded = await uploadSupportAttachment(engine, entry.marketId, entry.id, media.id, media.file, controller.signal);
      if (!controller.signal.aborted) act({ action: "reply", text, attachmentId: uploaded.id, ...(scoped && { attachmentContentType: uploaded.contentType }) });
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
    <div className={styles.caseWorkspace} data-profile-open={profileOpen || undefined}>
      <section className={"main conversation " + styles.thread} aria-label={name}>
        <header className={"conv-head " + styles.threadHeader}>
          <button type="button" className="icon-btn back" aria-label={t("common.actions.back")} disabled={sending || uploading} onClick={onBack}>
            <ArrowLeft size={19} aria-hidden="true" />
          </button>
          <Avatar name={name} colorIndex={color} size={34} decorative />
          <div className="conv-title">
            <h1 ref={heading} tabIndex={-1}>
              <span className="ellipsis">{name}</span>
            </h1>
            <p className="ellipsis">{[detail?.assigneeName && t("workspace.supportInbox.team.owner") + " · " + detail.assigneeName, ...headingDetails].filter(Boolean).join(" · ")}</p>
          </div>
          <div ref={setCallToolbar} className={styles.headerCalls} />
          <button
            type="button"
            ref={profileToggle}
            className="icon-btn"
            aria-label={t("workspace.supportInbox.caseDetails")}
            title={t("workspace.supportInbox.caseDetails")}
            aria-expanded={profileOpen}
            aria-controls={profileOpen ? "griip-support-profile" : undefined}
            onClick={toggleProfile}
          >
            <Icon name="navigation.profile" size={20} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("workspace.supportInbox.moreCaseActions")}
            title={t("workspace.supportInbox.moreCaseActions")}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu.anchor)}
            onClick={(event) => menu.open(event.currentTarget)}
          >
            <Ellipsis size={19} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={"icon-btn " + styles.searchToggle}
            aria-label={t("workspace.supportInbox.searchLoaded")}
            aria-expanded={searchOpen}
            onClick={() => {
              setSearchOpen(!searchOpen);
              if (searchOpen) {
                setMessageQuery("");
                setSearchFocus(null);
              } else requestAnimationFrame(() => searchInput.current?.focus());
            }}
          >
            <Search size={18} aria-hidden="true" />
          </button>
          <form
            className={styles.headerSearch}
            data-open={searchOpen || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              jumpToMatch(1);
            }}
          >
            <input
              ref={searchInput}
              className="input"
              type="search"
              aria-label={t("workspace.supportInbox.searchLoaded")}
              placeholder={t("workspace.supportInbox.searchLoaded")}
              value={messageQuery}
              onChange={(event) => {
                setMessageQuery(event.target.value);
                setSearchFocus(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setMessageQuery("");
                  setSearchFocus(null);
                } else if (event.key === "Enter" && event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  jumpToMatch(-1);
                }
              }}
            />
            <button type="submit" className="icon-btn" title={t("workspace.supportInbox.searchLoaded")} aria-label={t("workspace.supportInbox.searchLoaded")} disabled={matches.length === 0}>
              <Search size={17} aria-hidden="true" />
            </button>
          </form>
        </header>
        {menu.anchor && <Menu anchor={menu.anchor} entries={caseActions} label={t("workspace.supportInbox.moreCaseActions")} onClose={menu.close} align="end" />}
        {(audioCall || videoCall) && detail && detail.assigneeId === agentId && detail.status !== "RESOLVED" &&
          <SupportCallControls marketId={entry.marketId} caseId={entry.id} toolbar={callToolbar} audioCall={audioCall} videoCall={videoCall} screenShare={screenShare} />}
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
          {keyword && (
            <p className={styles.searchStatus} role="status">
              {t("workspace.supportInbox.loadedMatches", { count: matches.length })}
            </p>
          )}
          {detail && (
            <>
              <ol
                ref={timeline}
                tabIndex={0}
                aria-label={supportTitle(t)}
                aria-live={loadingEarlier ? "off" : "polite"}
                aria-relevant="additions"
                className={"messages scroll " + styles.timeline}
                onScroll={(event) => {
                  const list = event.currentTarget;
                  pinLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 28;
                }}
              >
                {detail.before && (
                  <li className={styles.loadEarlier}>
                    <button type="button" className="btn" disabled={loadingEarlier} onClick={() => void loadEarlier(detail.before!)}>
                      {t(loadingEarlier ? "messaging.conv_restoring" : "messaging.interface.load_earlier_messages_33fd46b")}
                    </button>
                  </li>
                )}
                {detail.messages.map((item, index) => {
                  const previous = detail.messages[index - 1];
                  const time = new Date(item.createdAt).getTime();
                  const prevTime = previous ? new Date(previous.createdAt).getTime() : NaN;
                  const newDay = Number.isFinite(time) && !sameDay(time, prevTime);
                  const author = staffReplyAuthor(item);
                  const showAuthor = newDay || !previous || previous.role !== item.role || previous.visibility !== item.visibility ||
                    staffReplyAuthor(previous) !== author || time - prevTime > 5 * 60_000;
                  const isInternal = item.visibility === "INTERNAL" && item.role !== "SYSTEM";
                  const senderName = item.role === "CUSTOMER" ? name : isInternal ? t("workspace.supportInbox.internalNote") : author ?? supportTitle(t);
                  return (
                    <Fragment key={item.id}>
                      {newDay && (
                        <li className="day">
                          <span>{dayLabel(time)}</span>
                        </li>
                      )}
                      {item.role === "SYSTEM" ? (
                        <li className={styles.systemMessage} data-message-id={item.id} data-search-hit={matchIds.has(item.id) || undefined} data-current-match={searchFocus === item.id || undefined}>
                          {timelineText(t, item, detail.assignableStaff)}
                        </li>
                      ) : (
                        <li
                          className={"msg " + (showAuthor ? "first " : "") + styles.message}
                          data-message-id={item.id}
                          data-internal={isInternal || undefined}
                          data-search-hit={matchIds.has(item.id) || undefined}
                          data-current-match={searchFocus === item.id || undefined}
                        >
                          <div className="msg-gutter">
                            {showAuthor ? (
                              <Avatar
                                name={senderName}
                                colorIndex={item.role === "CUSTOMER" ? color : 4}
                                size={38}
                                decorative
                              />
                            ) : Number.isFinite(time) ? (
                              <time dateTime={new Date(time).toISOString()}>{clock(time)}</time>
                            ) : null}
                          </div>
                          <div className={styles.messageBody}>
                            {showAuthor && (
                              <div className="msg-head">
                                <strong className={item.role === "AGENT" ? styles.staffName : styles.customerName}>{senderName}</strong>
                                {Number.isFinite(time) && <time dateTime={new Date(time).toISOString()}>{clock(time)}</time>}
                              </div>
                            )}
                            {item.text && <div className="msg-text">{item.text}</div>}
                            {item.attachment && <CaseAttachment key={item.attachment.id} entry={entry} item={item.attachment} onMediaLoad={() => {
                              const list = timeline.current;
                              if (list && pinLatest.current) list.scrollTop = list.scrollHeight;
                            }} />}
                            {item.role === "AGENT" && item.visibility === "PUBLIC" && item.delivery && (
                              <small className={"msg-meta" + (item.delivery === "delivered" ? " read" : "")}>
                                {item.sequence !== undefined && item.sequence <= (detail.customerRead ?? 0) ? t("workspace.supportInbox.team.seen") : t(
                                  item.delivery === "delivered"
                                    ? "messaging.interface.delivered_9061156"
                                    : item.delivery === "bridged"
                                      ? "messaging.interface.sent_c16bc82"
                                      : "messaging.interface.queued_661ff40",
                                )}
                              </small>
                            )}
                          </div>
                        </li>
                      )}
                    </Fragment>
                  );
                })}
              </ol>
              {showVoice ? (
                <VoiceBar
                  onClose={() => { setVoiceOpen(false); requestAnimationFrame(() => messageInput.current?.focus()); }}
                  onSend={async (clip) => {
                    const file = new File([clip.blob], voiceFileName(clip.mime), { type: baseMime(clip.mime) });
                    const selected = selectAttachment(file);
                    setVoiceOpen(false);
                    if (selected) await submitMessage(selected);
                    requestAnimationFrame(() => messageInput.current?.focus());
                  }}
                />
              ) : <form
                className={"composer-wrap " + styles.composerWrap}
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitMessage();
                }}
              >
                <div className={styles.composeModes} role="group" aria-label={t("messaging.reply")}>
                  <button type="button" aria-pressed={mode === "reply"} disabled={locked || !replyEnabled} onClick={() => { setVoiceOpen(false); setMode("reply"); }}>
                    {t("workspace.supportInbox.replyToCustomer")}
                  </button>
                  <button type="button" aria-pressed={mode === "note"} disabled={locked || !manageEnabled} onClick={() => { setVoiceOpen(false); setMode("note"); }}>
                    {t("workspace.supportInbox.internalNote")}
                  </button>
                </div>
                {!allowCompose && (
                  <div className={styles.composeNotice}>
                    <p role="status" className="muted">
                      {t(!modeEnabled ? "workspace.supportInbox.actionUnavailable" : assignedElsewhere && !sharedInbox ? "workspace.supportInbox.replyAssigned" : "workspace.supportInbox.replyResolved")}
                    </p>
                    {detail.status === "RESOLVED" && allowWorkflowAction && (
                      <button type="button" className="btn" onClick={() => changeStatus("reopen")}>
                        {t("workspace.interface.reopen_a886d1d")}
                      </button>
                    )}
                  </div>
                )}
                {mode === "reply" && attachmentDraft && (
                  <div className={styles.selectedAttachment}>
                    <Paperclip size={16} aria-hidden="true" />
                    <span className="ellipsis">{attachmentDraft.file.name}</span>
                    {uploading && <small role="status">{t("workspace.supportInbox.uploadingAttachment")}</small>}
                    <button type="button" className="icon-btn" disabled={locked} aria-label={t("common.actions.remove")} onClick={() => setAttachmentDraft(null)}>
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                )}
                <div className={"composer " + styles.composer} data-note={mode === "note" || undefined}>
                  {mode === "reply" && attachmentsEnabled && (
                    <>
                      <input
                        ref={fileInput}
                        hidden
                        type="file"
                        accept={fileAccept}
                        disabled={locked || !allowCompose}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) selectAttachment(file);
                          event.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t("workspace.supportInbox.addAttachment")}
                        title={t("workspace.supportInbox.addAttachment")}
                        disabled={locked || !allowCompose}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip size={19} aria-hidden="true" />
                      </button>
                    </>
                  )}
                  <textarea
                    ref={messageInput}
                    id="griip-support-message"
                    rows={1}
                    maxLength={2000}
                    aria-label={t(mode === "note" ? "workspace.supportInbox.internalNote" : "workspace.supportInbox.replyToCustomer")}
                    placeholder={mode === "note" ? t("workspace.supportInbox.internalNote") : t("workspace.supportInbox.messageCustomer", { name })}
                    value={draft}
                    disabled={locked || !allowCompose}
                    onChange={(event) => setDrafts((current) => ({ ...current, [mode]: event.target.value }))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                        event.preventDefault();
                        void submitMessage();
                      }
                    }}
                  />
                  {mode === "reply" && voiceSupported && !draft.trim() && !attachmentDraft ? (
                    <button className="send-btn" type="button" aria-label={t("workspace.supportInbox.recordVoiceNote")} title={t("workspace.supportInbox.recordVoiceNote")}
                      disabled={locked || !allowCompose || Boolean(attachmentDraft)} onClick={() => setVoiceOpen(true)}>
                      <Mic size={19} aria-hidden="true" />
                    </button>
                  ) : (
                  <button
                    type="submit"
                    className="send-btn"
                    aria-label={t(uploading ? "workspace.supportInbox.uploadingAttachment" : sending ? "common.status.loading" : mode === "note" ? "common.actions.save" : "messaging.send")}
                    title={t(mode === "note" ? "common.actions.save" : "messaging.send")}
                    disabled={!canSend || locked || !allowCompose}
                  >
                    <Icon name="communication.send" size={18} />
                  </button>
                  )}
                </div>
              </form>}
            </>
          )}
        </div>
      </section>
      {profileOpen && (
        <aside className={"panel profile-panel " + styles.profile} id="griip-support-profile" aria-label={t("workspace.supportInbox.caseDetails")}>
          <div className="profile-panel-scroll scroll">
            <div className={"profile-banner " + styles.profileBanner}>
              <button ref={profileClose} type="button" className="icon-btn" aria-label={t("common.actions.close")} onClick={closeProfile}>
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <div className="profile-panel-body">
              <div className="profile-panel-avatar">
                <Avatar name={name} colorIndex={color} size={76} decorative />
              </div>
              <h2 className="profile-panel-name">{name}</h2>
              <p className="profile-handle">{contact || identityName(t, detail?.identity ?? entry.identity)}</p>
              <dl className={styles.profileFacts}>
                <div>
                  <dt>{t("workspace.supportInbox.market")}</dt>
                  <dd>
                    {marketLabel(entry.marketId)} · {channelName(t, entry.channel)}
                  </dd>
                </div>
                <div>
                  <dt>{t("workspace.supportInbox.caseStatus")}</dt>
                  <dd>{t(statusLabel[detail?.status ?? entry.status])}</dd>
                </div>
                {issueId && (
                  <div>
                    <dt>{t("workspace.supportInbox.issueId")}</dt>
                    <dd>{issueId}</dd>
                  </div>
                )}
                {detail?.productName && (
                  <div>
                    <dt>{t("workspace.supportInbox.verifiedProduct")}</dt>
                    <dd>{detail.productName}</dd>
                  </div>
                )}
                {detail?.orderReference && (
                  <div>
                    <dt>{t("workspace.supportInbox.verifiedOrder")}</dt>
                    <dd>{[detail.orderReference, detail.orderStatus].filter(Boolean).join(" · ")}</dd>
                  </div>
                )}
              </dl>
              {relatedIssues.length > 1 && (
                <div className={styles.profileForm}>
                  <label htmlFor="griip-support-other-issues">{t("workspace.supportInbox.customerIssues")}</label>
                  <select id="griip-support-other-issues" className="input" value={entry.id} disabled={locked || showVoice} onChange={(event) => {
                    const item = relatedIssues.find(issue => issue.id === event.target.value);
                    if (item) onIssue(item);
                  }}>
                    {relatedIssues.map(issue => (
                      <option key={issue.id} value={issue.id}>
                        {[issue.issueId ?? shortWhen(new Date(issue.updatedAt).getTime()), t(statusLabel[issue.status]), issue.unread && t("workspace.supportInbox.unread")].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {detail && (
                <>
                  {sharedInbox && markers && (
                    <section className={styles.markerPanel} aria-label={t("workspace.supportInbox.team.markers")}>
                      <strong>{t("workspace.supportInbox.team.markers")}</strong>
                      <label htmlFor="team-lead">{t("workspace.supportInbox.team.leadStage")}</label>
                      <select id="team-lead" className="input" disabled={!allowTeamAction} value={markers.lead ?? "intake"}
                        onChange={(event) => setMarkers({ lead: event.target.value as SupportMarkers["lead"] })}>
                        {leads.map((key) => <option key={key} value={key}>{t(`workspace.supportInbox.team.${key}`)}</option>)}
                      </select>
                      <label htmlFor="team-order">{t("workspace.supportInbox.team.orderMarker")}</label>
                      <select id="team-order" className="input" disabled={!allowTeamAction} value={markers.order ?? ""}
                        onChange={(event) => setMarkers({ order: (event.target.value || undefined) as SupportMarkers["order"] })}>
                        <option value="">{t("workspace.supportInbox.team.selectMarker")}</option>
                        {orderStages.map((key) => <option key={key} value={key}>{t(`workspace.supportInbox.team.${key}`)}</option>)}
                      </select>
                      <small className="muted">{t("workspace.supportInbox.team.staffOnly")}</small>
                      <div className={styles.workflowButtons}>
                        <button type="button" className="btn" disabled={!allowTeamAction} aria-pressed={!!markers.followUp}
                          onClick={() => setMarkers({ followUp: !markers.followUp })}>★ {t("workspace.supportInbox.team.followUp")}</button>
                        <button type="button" className="btn" disabled={!allowTeamAction} aria-pressed={!!markers.flagged}
                          onClick={() => setMarkers({ flagged: !markers.flagged })}>⚑ {t("workspace.supportInbox.team.flagged")}</button>
                      </div>
                      <select aria-label={t("workspace.supportInbox.conversations")} className="input" disabled={!allowTeamAction} value={markers.folder ?? "inbox"}
                        onChange={(event) => setMarkers({ folder: event.target.value as SupportMarkers["folder"] })}>
                        <option value="inbox">{t("workspace.supportInbox.team.restore")}</option>
                        {(["done", "spam", "trash"] as const).map((key) => <option key={key} value={key}>{t(`workspace.supportInbox.team.${key}`)}</option>)}
                      </select>
                    </section>
                  )}
                  <div className={styles.profileSection}>
                    <small className="muted">
                      {t(detail.assigneeId === agentId ? "workspace.supportInbox.assignedToYou" : detail.assigneeId ? "workspace.supportInbox.assigned" : "workspace.supportInbox.unassigned")}
                      {assignedElsewhere && detail.assigneeName && " · " + detail.assigneeName}
                    </small>
                    <div className={styles.workflowButtons}>
                      {canClaim && (
                        <button type="button" className="btn" disabled={!allowWorkflowAction} onClick={() => act({ action: "claim" })}>
                          {t("workspace.supportInbox.claim")}
                        </button>
                      )}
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
                    {manageEnabled && (sharedInbox || !assignedElsewhere) && detail.status !== "RESOLVED" && detail.assignableStaff?.some((staff) => staff.id !== detail.assigneeId && (staff.id !== agentId || assignedElsewhere)) && (
                      <form
                        className={styles.profileForm}
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (assignTo && allowTeamAction) act({ action: "assign", assignTo, expectedRevision: detail.revision });
                        }}
                      >
                        <label htmlFor="griip-support-assignee">{t("workspace.supportInbox.assignTo")}</label>
                        <div className={styles.profileFormRow}>
                          <select id="griip-support-assignee" className="input grow" value={assignTo} disabled={locked} onChange={(event) => setAssignTo(event.target.value)}>
                            <option value="">{t("workspace.supportInbox.staff")}</option>
                            {detail.assignableStaff
                              .filter((staff) => staff.id !== detail.assigneeId && (staff.id !== agentId || assignedElsewhere))
                              .map((staff) => (
                                <option key={staff.id} value={staff.id}>
                                  {staff.name}
                                </option>
                              ))}
                          </select>
                          <button type="submit" className="btn" disabled={!assignTo || locked}>
                            {t("workspace.supportInbox.assign")}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                  {detail.labels && (
                    <form
                      className={styles.profileForm}
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (allowTeamAction && labelsDraft !== null) saveLabels();
                      }}
                    >
                      <label htmlFor="griip-support-labels">{t("workspace.supportInbox.staffLabels")}</label>
                      {detail.labels.length > 0 && (
                        <div className={styles.labelList}>
                          {detail.labels.map((label) => (
                            <span key={label} className={styles.labelChip}>
                              {label}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className={styles.profileFormRow}>
                        <input
                          id="griip-support-labels"
                          className="input grow"
                          value={labelsDraft ?? detail.labels.join(", ")}
                          placeholder={t("workspace.supportInbox.labelsPlaceholder")}
                          disabled={!allowTeamAction}
                          maxLength={272}
                          onChange={(event) => setLabelsDraft(event.target.value)}
                        />
                        <button type="submit" className="btn" disabled={!allowTeamAction || labelsDraft === null}>
                          {t("common.actions.save")}
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
