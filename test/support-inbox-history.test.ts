import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import type { Engine } from "../src/sync/engine";
import { actOnSupportCall, downloadSupportAttachment, joinSupportCall, mergeSupportPage, readSupportCall, uploadSupportAttachment, type SupportDetail } from "../src/sync/griipBuddySupport";

afterEach(() => vi.unstubAllGlobals());

describe("staff support history", () => {
  it("retains newer delivery state and ignores a page whose cursor is no longer current", () => {
    const latest: SupportDetail = {
      id: "support-case",
      marketId: "bd",
      channel: "website",
      status: "WAITING",
      assigneeId: "agent",
      revision: 4,
      updatedAt: 10,
      before: 2,
      messages: [
        { id: "previous", sequence: 2, role: "AGENT", visibility: "PUBLIC", text: "old reply", createdAt: 2, delivery: "delivered" },
        { id: "current", sequence: 4, role: "AGENT", visibility: "PUBLIC", text: "new reply", createdAt: 4, delivery: "bridged" },
      ],
    };
    const stale: SupportDetail = { ...latest, revision: 2, messages: [{ ...latest.messages[0], delivery: "bridged" }] };
    expect(mergeSupportPage(latest, stale).messages.map((message) => message.delivery)).toEqual(["delivered", "bridged"]);
    const page = { ...latest, before: null, messages: [{ ...latest.messages[0], id: "earliest", sequence: 1 }] };
    expect(mergeSupportPage(latest, page, 5)).toBe(latest);
    expect(mergeSupportPage(latest, page, 2).messages.map((message) => message.sequence)).toEqual([1, 2, 4]);
  });
});

it("uses the authenticated support path for media and preserves the buffered file type", async () => {
  const api = new ApiClient("https://msg.example", { token: () => "signed-test-session", reauthenticate: async () => false });
  const engine = { api } as Engine;
  const attachment = { id: "98ed1868-52df-4b92-bce1-f15e6e6422d8", contentType: "image/png", size: 4, name: "support photo.png" } as const;
  const body = new Uint8Array([1, 2, 3, 4]);
  const observed: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    observed.push(request);
    return request.method === "POST" ? Response.json({ attachment }) : new Response(body, { headers: { "content-type": attachment.contentType } });
  });
  const file = new File([body], attachment.name, { type: attachment.contentType });
  expect(await uploadSupportAttachment(engine, "bd", "recipient-case", attachment.id, file)).toEqual(attachment);
  const downloaded = await downloadSupportAttachment(engine, "bd", "recipient-case", attachment);
  expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(body);
  expect(observed.map((request) => request.credentials)).toEqual(["omit", "omit"]);
  expect(observed.map((request) => request.headers.get("authorization"))).toEqual(["Bearer signed-test-session", "Bearer signed-test-session"]);
  expect(observed[0].headers.get("content-type")).toBe("image/png");
  expect(new URL(observed[0].url).searchParams.get("name")).toBe(attachment.name);
  expect(new URL(observed[1].url).pathname).toBe(`/v2/griipbuddy-support/markets/bd/cases/recipient-case/attachments/${attachment.id}`);
  await expect(downloadSupportAttachment(engine, "bd", "recipient-case", { ...attachment, size: 5 })).rejects.toThrow("verified metadata");
});

it("keeps website call actions and LiveKit grants inside the authenticated support case", async () => {
  const api = new ApiClient("https://msg.example", { token: () => "signed-test-session", reauthenticate: async () => false });
  const engine = { api } as Engine;
  const id = "a76ce300-3317-4d3e-a182-b6172b5c3975";
  const casePath = "/v2/griipbuddy-support/markets/bd/cases/recipient-case/call";
  const active = { id, state: "ACTIVE", kind: "video", startedBy: "customer", expiresAt: "2026-11-28T12:00:00.000Z", endReason: null };
  const event = { action: "accept", eventId: "e49180f4-55effd-4b2b-8fcf-bc12a43ea4a4", callId: id } as const;
  const requests: Array<{ path: string; method: string; bearer: string | null; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push({ path, method: request.method, bearer: request.headers.get("authorization"), body: request.method === "POST" ? await request.json() : null });
    if (path.endsWith("/token")) return Response.json({ media: { url: "wss://rtc.example", token: "test-media-grant" } });
    return Response.json({ available: true, call: { ...active, state: request.method === "GET" ? "RINGING" : "ACTIVE" } });
  });
  expect((await readSupportCall(engine, "bd", "recipient-case")).call?.state).toBe("RINGING");
  expect((await actOnSupportCall(engine, "bd", "recipient-case", event)).call).toEqual(active);
  expect(await joinSupportCall(engine, "bd", "recipient-case", id, new AbortController().signal)).toEqual({ url: "wss://rtc.example", token: "test-media-grant" });
  expect(requests).toEqual([
    { path: casePath, method: "GET", bearer: "Bearer signed-test-session", body: null },
    { path: casePath, method: "POST", bearer: "Bearer signed-test-session", body: event },
    { path: casePath + "/token", method: "POST", bearer: "Bearer signed-test-session", body: { callId: id } },
  ]);
});
