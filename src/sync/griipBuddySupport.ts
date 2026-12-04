import { z } from "zod";
import { ApiError } from "../api/client";
import type { Engine } from "./engine";

const marketPath = () => "/v2/griipbuddy-support/markets";
export const GRIIPBUDDY_SUPPORT_FEATURE = "griipbuddy-support";
export const GRIIPBUDDY_SUPPORT_CALLS_FEATURE = "griipbuddy-support-calls";

const timestamp = z.union([z.string(), z.number()]);
export const SUPPORT_ATTACHMENT_LIMIT = 50_000_000;
const legacySupportMediaTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm", "video/quicktime"] as const;
const supportMediaTypes = [...legacySupportMediaTypes, "application/pdf", "audio/mp4", "audio/webm", "audio/ogg"] as const;
export const supportMediaAccept = legacySupportMediaTypes.join(",");
export const supportMediaType = z.enum(supportMediaTypes);
const attachment = z.object({
  id: z.uuid(),
  contentType: supportMediaType,
  size: z.number().int().positive().max(SUPPORT_ATTACHMENT_LIMIT),
  name: z.string(),
});
const supportMarkers = z.strictObject({
  folder: z.enum(["inbox", "done", "spam", "trash"]).optional(),
  followUp: z.boolean().optional(),
  flagged: z.boolean().optional(),
  lead: z.enum(["intake", "interested", "qualified", "converted", "lost"]).optional(),
  order: z.enum(["placed", "accepted", "processing", "shipped", "delivered", "cancelled", "returned"]).optional(),
});
export type SupportMarkers = z.infer<typeof supportMarkers>;
const marketCases = z.object({
  cases: z.array(
    z.object({
      id: z.string(),
      issueId: z.string().optional(),
      customerProfileId: z.string().optional(),
      marketId: z.string(),
      channel: z.enum(["website", "whatsapp"]),
      status: z.enum(["OPEN", "WAITING", "RESOLVED"]),
      assigneeId: z.string().nullable(),
      revision: z.number().int().nonnegative().optional(),
      department: z.string().nullish(),
      updatedAt: timestamp,
      needsReply: z.boolean().optional(),
      unread: z.boolean().optional(),
      customerSequence: z.number().int().nonnegative().optional(),
      identity: z.enum(["shopper", "guest", "unknown"]).optional(),
      assigneeName: z.string().nullish(),
      preview: z.string().nullish(),
      lastMessage: z.object({ text: z.string(), role: z.enum(["CUSTOMER", "AGENT"]) }).optional(),
      customer: z.object({ displayName: z.string(), maskedContact: z.string().optional() }).optional(),
      labels: z.array(z.string()).optional(),
      markers: supportMarkers.optional(),
      customerRead: z.number().int().nonnegative().optional(),
    }),
  ),
});
const caseDetail = z.object({
  case: marketCases.shape.cases.element.extend({
    orderReference: z.string().nullish(),
    orderStatus: z.string().nullish(),
    productName: z.string().nullish(),
    assignableStaff: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
    queuedActions: z.number().int().nonnegative().optional(),
    before: z.number().int().positive().nullish(),
    messages: z.array(
      z.object({
        id: z.string(),
        sequence: z.number().int().positive().optional(),
        role: z.enum(["CUSTOMER", "AGENT", "SYSTEM"]),
        visibility: z.enum(["PUBLIC", "INTERNAL"]),
        text: z.string(),
        authorName: z.string().trim().min(1).max(200).optional().catch(undefined),
        createdAt: timestamp,
        delivery: z.enum(["accepted", "bridged", "delivered"]).optional(),
        attachment: attachment.optional(),
      }),
    ),
  }),
});
const markets = z.object({
  markets: z.array(z.string()),
  agentId: z.string(),
  attachmentsEnabled: z.boolean().optional(),
  textOnlyMarkets: z.array(z.string()).optional(),
  marketCapabilities: z.record(z.string(), z.object({
    reply: z.boolean().optional(),
    files: z.boolean().optional(),
    voiceNotes: z.boolean().optional(),
    audioCall: z.boolean().optional(),
    videoCall: z.boolean().optional(),
    screenShare: z.boolean().optional(),
    manage: z.boolean().optional(),
  })).optional(),
});

export type SupportCase = z.infer<typeof marketCases>["cases"][number];
export type SupportDetail = z.infer<typeof caseDetail>["case"];
export type SupportAttachment = z.infer<typeof attachment>;
type SupportScope = z.infer<typeof markets>;
export type StaffSupportQueue = SupportScope & { cases: SupportCase[]; unavailableMarkets: string[]; blockedMarkets: string[] };

/** Keep same-agent history during transport faults, under only the latest authenticated market grants. */
export function reconcileStaffQueue(previous: StaffSupportQueue | null, scope: SupportScope, reads?: PromiseSettledResult<SupportCase[]>[]): StaffSupportQueue {
  const owned = previous?.agentId === scope.agentId ? previous : null;
  const blockedMarkets = scope.markets.filter((market, index) => {
    const read = reads?.[index];
    return read?.status !== "fulfilled" && ((read?.status === "rejected" && read.reason instanceof ApiError && read.reason.status === 403) || owned?.blockedMarkets.includes(market));
  });
  const blocked = new Set(blockedMarkets);
  const cases = scope.markets.flatMap((market, index) => {
    if (blocked.has(market)) return [];
    const read = reads?.[index];
    return (read?.status === "fulfilled" ? read.value : (owned?.cases ?? [])).filter((item) => item.marketId === market);
  });
  return {
    ...scope,
    markets: scope.markets.filter((market) => !blocked.has(market)),
    cases,
    blockedMarkets,
    unavailableMarkets: scope.markets.filter((market, index) => !blocked.has(market) && (reads ? reads[index]?.status === "rejected" : owned?.unavailableMarkets.includes(market))),
  };
}

export type SupportAction =
  | { action: "reply"; text: string; attachmentId?: string; attachmentContentType?: SupportAttachment["contentType"] }
  | { action: "note"; text: string }
  | { action: "claim" }
  | { action: "assign"; assignTo: string; expectedRevision?: number }
  | { action: "setMarkers"; markers: SupportMarkers; expectedRevision: number }
  | { action: "setLabels"; labels: string[]; expectedRevision?: number }
  | { action: "waiting" | "resolve" | "reopen"; expectedRevision?: number };
export type SupportActionEvent = SupportAction & { eventId: string };
const actionState = z.object({ state: z.enum(["pending", "bridged", "rejected"]) });

/** Release a stalled poll even if a prior fetch or sign-in recovery has not settled. */
export function expireStaffRead(slot: { current: AbortController | null }, request: AbortController, milliseconds: number, onExpire?: () => void) {
  const timer = setTimeout(() => {
    if (slot.current !== request) return;
    slot.current = null;
    request.abort();
    onExpire?.();
  }, milliseconds);
  function clear() {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", clear);
  }
  request.signal.addEventListener("abort", clear, { once: true });
  return clear;
}

const supportCall = z.object({
  id: z.uuid(),
  kind: z.enum(["audio", "video"]),
  state: z.enum(["RINGING", "ACTIVE", "ENDED"]),
  startedBy: z.enum(["staff", "customer"]),
  expiresAt: z.iso.datetime(),
  endReason: z.enum(["declined", "ended", "expired", "assignment_changed"]).nullable(),
});
const supportCallState = z.object({ available: z.boolean(), call: supportCall.nullable() });
const supportCallMedia = z.object({ media: z.object({ url: z.url().startsWith("wss://"), token: z.string().min(1), screenShareEnabled: z.boolean().optional() }) });
export type StaffSupportCall = z.infer<typeof supportCall>;
export type StaffSupportCallState = z.infer<typeof supportCallState>;
export type StaffSupportCallAction = { action: "start"; kind: StaffSupportCall["kind"] } | { action: "accept" | "decline" | "end"; callId: string };

export function mergeSupportPage(current: SupportDetail | null, next: SupportDetail, requestedBefore?: number): SupportDetail {
  if (!current) return next;
  const earlier = requestedBefore !== undefined;
  if (earlier && current.before !== requestedBefore) return current;
  const change = current.revision !== undefined && next.revision !== undefined ? current.revision - next.revision : new Date(current.updatedAt).getTime() - new Date(next.updatedAt).getTime();
  const latest = earlier || change > 0 ? current : next;
  const currentStart = current.messages[0]?.sequence;
  const currentEnd = current.messages.at(-1)?.sequence;
  const nextStart = next.messages[0]?.sequence;
  const nextEnd = next.messages.at(-1)?.sequence;
  if (!earlier && ((nextStart !== undefined && currentEnd !== undefined && nextStart > currentEnd) || (currentStart !== undefined && nextEnd !== undefined && currentStart > nextEnd))) return latest;

  const rank = { accepted: 0, bridged: 1, delivered: 2 };
  const byId = new Map(current.messages.map((item) => [item.id, item]));
  for (const item of next.messages) {
    const previous = byId.get(item.id);
    if (!previous?.delivery || (item.delivery && rank[item.delivery] > rank[previous.delivery])) byId.set(item.id, item);
  }
  const messages = [...byId.values()].sort((a, b) =>
    a.sequence !== undefined && b.sequence !== undefined ? a.sequence - b.sequence : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  return { ...latest, customerRead: Math.max(current.customerRead ?? 0, next.customerRead ?? 0), before: earlier || (nextStart ?? Infinity) < (currentStart ?? Infinity) ? next.before : current.before, messages };
}

export function supportMarkets(engine: Engine, signal?: AbortSignal) {
  return engine.api.json("GET", marketPath(), markets, { signal });
}

export async function supportCases(engine: Engine, marketId: string, signal?: AbortSignal) {
  return (await engine.api.json("GET", `${marketPath()}/${encodeURIComponent(marketId)}/cases`, marketCases, { signal })).cases;
}

const casePath = (marketId: string, caseId: string) => `${marketPath()}/${encodeURIComponent(marketId)}/cases/${encodeURIComponent(caseId)}`;
const attachmentPath = (marketId: string, caseId: string, id: string) => `${casePath(marketId, caseId)}/attachments/${encodeURIComponent(id)}`;

export async function uploadSupportAttachment(engine: Engine, marketId: string, caseId: string, id: string, file: File, signal?: AbortSignal) {
  const path = `${attachmentPath(marketId, caseId, id)}?name=${encodeURIComponent(file.name)}`;
  return (await engine.api.json("POST", path, z.object({ attachment }), { file, signal })).attachment;
}

export async function downloadSupportAttachment(engine: Engine, marketId: string, caseId: string, item: SupportAttachment, signal?: AbortSignal) {
  const response = await engine.api.response(attachmentPath(marketId, caseId, item.id), { signal });
  const blob = await response.blob();
  if (blob.size !== item.size || blob.type !== item.contentType) throw new Error("Support attachment does not match the verified metadata");
  return blob;
}

export async function supportDetail(engine: Engine, marketId: string, caseId: string, options: { before?: number; signal?: AbortSignal } = {}) {
  const query = options.before === undefined ? "" : `?before=${options.before}`;
  return (await engine.api.json("GET", `${casePath(marketId, caseId)}${query}`, caseDetail, { signal: options.signal })).case;
}

export async function supportAction(engine: Engine, marketId: string, caseId: string, body: SupportActionEvent) {
  return (await engine.api.json("POST", `${casePath(marketId, caseId)}/actions`, caseDetail, { body })).case;
}

export function supportRead(engine: Engine, marketId: string, caseId: string, messageId: string) {
  return engine.api.json("POST", `${casePath(marketId, caseId)}/read`, z.object({ through: z.number().int().positive() }), {
    body: { messageId },
  });
}

export function supportActionState(engine: Engine, marketId: string, caseId: string, eventId: string, signal?: AbortSignal) {
  return engine.api.json("GET", `${casePath(marketId, caseId)}/actions/${encodeURIComponent(eventId)}`, actionState, { signal });
}

export function readSupportCall(engine: Engine, marketId: string, caseId: string, signal?: AbortSignal) {
  return engine.api.json("GET", `${casePath(marketId, caseId)}/call`, supportCallState, { signal });
}

export function actOnSupportCall(engine: Engine, marketId: string, caseId: string, action: StaffSupportCallAction & { eventId: string }, signal?: AbortSignal) {
  return engine.api.json("POST", `${casePath(marketId, caseId)}/call`, supportCallState, { body: action, signal });
}

export async function joinSupportCall(engine: Engine, marketId: string, caseId: string, callId: string, signal: AbortSignal) {
  return (await engine.api.json("POST", `${casePath(marketId, caseId)}/call/token`, supportCallMedia, { body: { callId }, signal })).media;
}
