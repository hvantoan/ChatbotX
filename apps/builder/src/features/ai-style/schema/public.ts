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
  workspaceId: z.string(),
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
  workspaceId: z.string(),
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
  inboxId: zodBigintAsString().nullable().optional(),
  includeAllScopes: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
})

export const listAiStyleProfilesResponse = z.object({
  data: z.array(aiStyleProfileResourceSchema),
})

export const triggerAiStyleScanRequest = z.object({
  inboxId: zodBigintAsString(),
  rangeDays: z.number().int().min(1).max(90).default(60),
  senderIds: z.array(zodBigintAsString()).max(50).optional(),
})

export const triggerAiStyleScanResponse = z.object({
  queued: z.boolean(),
  scanRunId: z.string(),
  jobId: z.string(),
})

export const updateAiStyleProfileRulesRequest = z.object({
  profileId: zodBigintAsString(),
  rules: aiStyleRulesSchema,
  activate: z.boolean().optional(),
})

export const activateAiStyleProfileRequest = z.object({
  profileId: zodBigintAsString(),
})

export const listAiStyleMemoriesRequest = z.object({
  inboxId: zodBigintAsString().nullable().optional(),
  source: aiMemorySources.optional(),
  status: aiMemoryStatuses.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
})

export const listAiStyleMemoriesResponse = z.object({
  data: z.array(aiMemoryEntryResourceSchema),
})

export const deleteAiStyleMemoryRequest = z.object({
  memoryId: zodBigintAsString(),
})

export const deleteAiStyleMemoryResponse = z.object({
  deleted: z.boolean(),
})

export const getAiStyleStatsRequest = z.object({
  inboxId: zodBigintAsString().nullable().optional(),
  rangeDays: z.number().int().min(1).max(90).default(30),
})

export const getAiStyleStatsResponse = z.object({
  pending: z.number().int(),
  used: z.number().int(),
  edited: z.number().int(),
  skipped: z.number().int(),
  approvalRate: z.number(),
  activeMemories: z.number().int(),
})
