import {
  aiMemorySources,
  aiMemoryStatuses,
  aiStyleMetricsSchema,
  aiStyleProfileStatuses,
  aiStyleRulesSchema,
  aiStyleSourceStatsSchema,
} from "@inboxos.io/database/partials"
import { zodBigintAsString } from "@inboxos.io/utils"
import { z } from "zod"

export const aiStyleProfileResourceSchema = z.object({
  id: z.string(),
  inboxId: z.string().nullable(),
  version: z.number().int(),
  status: aiStyleProfileStatuses,
  metrics: aiStyleMetricsSchema,
  rules: aiStyleRulesSchema,
  sourceStats: aiStyleSourceStatsSchema,
  scanRunId: z.string().nullable(),
  createdById: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const aiMemoryEntryResourceSchema = z.object({
  id: z.string(),
  inboxId: z.string().nullable(),
  source: aiMemorySources,
  status: aiMemoryStatuses,
  sourceRefId: z.string().nullable(),
  tag: z.string().nullable(),
  customerText: z.string(),
  replyBubbles: z.array(z.string()),
  embeddingProvider: z.string(),
  embeddingModelId: z.string(),
  confidence: z.number(),
  hitCount: z.number().int(),
  lastVerifiedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const listAiStyleProfilesRequest = z.object({
  inboxId: zodBigintAsString()
    .nullable()
    .optional()
    .describe(
      "Filter by inbox id from `inboxes.list`, or null for the workspace-wide global scope.",
    ),
  includeAllScopes: z
    .boolean()
    .optional()
    .describe(
      "When true, returns profiles across the global scope and every inbox in the workspace.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of profile versions to return (1-100)."),
})

export const listAiStyleProfilesResponse = z.object({
  data: z.array(aiStyleProfileResourceSchema),
})

export const triggerAiStyleScanRequest = z.object({
  inboxId: zodBigintAsString().describe(
    "Inbox id from `inboxes.list` whose verified human replies will be scanned.",
  ),
  rangeDays: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(60)
    .describe("Number of recent days of message history to scan (1-90)."),
  senderIds: z
    .array(zodBigintAsString())
    .max(50)
    .optional()
    .describe(
      "Optional list of human agent user ids to include (at most 50). Omit to learn from all staff.",
    ),
})

export const triggerAiStyleScanResponse = z.object({
  queued: z.boolean(),
  scanRunId: z.string(),
  jobId: z.string(),
})

export const updateAiStyleProfileRulesRequest = z.object({
  profileId: zodBigintAsString().describe(
    "Existing style profile version id to clone and update.",
  ),
  rules: aiStyleRulesSchema.describe(
    "Updated L2 style rules to save on the new profile version.",
  ),
  activate: z
    .boolean()
    .optional()
    .describe(
      "Whether to activate the newly created version immediately (defaults to true).",
    ),
})

export const activateAiStyleProfileRequest = z.object({
  profileId: zodBigintAsString().describe(
    "Style profile version id to activate for its scope.",
  ),
})

export const listAiStyleMemoriesRequest = z.object({
  inboxId: zodBigintAsString()
    .nullable()
    .optional()
    .describe(
      "Filter by inbox id from `inboxes.list`, or null for workspace-wide global memories.",
    ),
  source: aiMemorySources
    .optional()
    .describe(
      "Filter by memory source (`history`, `used_draft`, `edited_draft`, `manual`).",
    ),
  status: aiMemoryStatuses
    .optional()
    .describe("Filter by memory status (`active`, `superseded`, `archived`)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of memory entries to return (1-100)."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Number of matching memory entries to skip for pagination."),
})

export const listAiStyleMemoriesResponse = z.object({
  data: z.array(aiMemoryEntryResourceSchema),
})

export const deleteAiStyleMemoryRequest = z.object({
  memoryId: zodBigintAsString().describe("L2 memory entry id to delete."),
})

export const deleteAiStyleMemoryResponse = z.object({
  deleted: z.boolean(),
})

export const getAiStyleStatsRequest = z.object({
  inboxId: zodBigintAsString()
    .nullable()
    .optional()
    .describe(
      "Filter stats by inbox id from `inboxes.list`, or null for the global scope.",
    ),
  rangeDays: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(30)
    .describe(
      "Trailing lookback window in days for draft approval stats (1-90).",
    ),
})

export const getAiStyleStatsResponse = z.object({
  pending: z.number().int(),
  used: z.number().int(),
  edited: z.number().int(),
  skipped: z.number().int(),
  approvalRate: z.number(),
  activeMemories: z.number().int(),
})
