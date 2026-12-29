import {
  botLogSourceSchema,
  botLogStatusSchema,
  botLogsTimeWindowSchema,
} from "@inboxos.io/business/bot-observability"
import { zodBigintAsString } from "@inboxos.io/utils"
import { z } from "zod"

export {
  botObservabilityLogsResponseSchema,
  botObservabilityOverviewSchema,
  masterTurnDetailSchema,
} from "@inboxos.io/business/bot-observability"

export const aiAgentLogsOverviewRequestSchema = z.object({
  window: botLogsTimeWindowSchema
    .default("7d")
    .describe("Time window to aggregate: `24h`, `7d`, or `30d`."),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default("UTC")
    .describe("IANA timezone used for time-series bucketing (default `UTC`)."),
  source: botLogSourceSchema
    .optional()
    .describe("Filter by bot source: `customer` or `master`."),
  provider: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "Optional AI provider name filter (e.g. `openai`, `openaiCompatible`).",
    ),
})

export const aiAgentLogsListRequestSchema = z.object({
  window: botLogsTimeWindowSchema
    .default("7d")
    .describe("Time window to search: `24h`, `7d`, or `30d`."),
  source: botLogSourceSchema
    .optional()
    .describe("Filter by bot source: `customer` or `master`."),
  provider: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Optional AI provider name filter."),
  status: botLogStatusSchema
    .optional()
    .describe(
      "Filter by normalized outcome: `error`, `recovered`, `skipped`, or `success`.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Page size (1-100, default 50)."),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .max(5000)
    .default(0)
    .describe("Row offset for pagination (default 0)."),
})

export const masterTurnIdParamSchema = z.object({
  id: zodBigintAsString().describe(
    "Master Agent turn trace id. Obtain it from `aiAgents.logs.list` where `source` is `master`.",
  ),
})
