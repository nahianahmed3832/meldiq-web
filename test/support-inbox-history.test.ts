import { describe, expect, it } from "vitest";
import { mergeSupportPage, type SupportDetail } from "../src/sync/griipBuddySupport";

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
