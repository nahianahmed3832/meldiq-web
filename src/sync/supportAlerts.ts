import { z } from "zod";
import type { ApiClient } from "../api/client";

const response = z.object({
  enabled: z.boolean(),
  alerts: z.array(z.object({ marketId: z.string(), caseId: z.uuid(), sequence: z.number().int().positive() })),
});

export function supportAlerts(api: ApiClient, signal?: AbortSignal) {
  return api.json("GET", "/v2/griipbuddy-support/alerts", response, { signal });
}
export const supportTag = (id: string) => "support-" + id;
