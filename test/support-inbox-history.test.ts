import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import type { Engine } from "../src/sync/engine";
import { downloadSupportAttachment, mergeSupportPage, uploadSupportAttachment, type SupportDetail } from "../src/sync/griipBuddySupport";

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
