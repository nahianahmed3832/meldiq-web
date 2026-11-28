import { z } from "zod";
import type { Engine } from "./engine";

const marketPath = () => "/v2/griipbuddy-support/markets";
export const GRIIPBUDDY_SUPPORT_FEATURE = "griipbuddy-support";

const timestamp = z.union([z.string(), z.number()]);
const marketCases = z.object({
  cases: z.array(
    z.object({
      id: z.string(),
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
    }),
  ),
});
const caseDetail = z.object({
  case: marketCases.shape.cases.element.extend({
    orderReference: z.string().nullish(),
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
        createdAt: timestamp,
        delivery: z.enum(["accepted", "bridged", "delivered"]).optional(),
      }),
    ),
  }),
});
const markets = z.object({ markets: z.array(z.string()), agentId: z.string() });

export type SupportCase = z.infer<typeof marketCases>["cases"][number];
export type SupportDetail = z.infer<typeof caseDetail>["case"];
export type SupportAction =
  | { action: "reply" | "note"; text: string }
  | { action: "claim" }
  | { action: "assign"; assignTo: string; expectedRevision?: number }
  | { action: "waiting" | "resolve" | "reopen"; expectedRevision?: number };
export type SupportActionEvent = SupportAction & { eventId: string };
const actionState = z.object({ state: z.enum(["pending", "bridged", "rejected"]) });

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
  return { ...latest, before: earlier || (nextStart ?? Infinity) < (currentStart ?? Infinity) ? next.before : current.before, messages };
}

export function supportMarkets(engine: Engine, signal?: AbortSignal) {
  return engine.api.json("GET", marketPath(), markets, { signal });
}

export async function supportCases(engine: Engine, marketId: string, signal?: AbortSignal) {
  return (await engine.api.json("GET", `${marketPath()}/${encodeURIComponent(marketId)}/cases`, marketCases, { signal })).cases;
}

const casePath = (marketId: string, caseId: string) => `${marketPath()}/${encodeURIComponent(marketId)}/cases/${encodeURIComponent(caseId)}`;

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
