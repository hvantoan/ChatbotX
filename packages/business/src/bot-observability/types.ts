import { z } from "zod"
import {
  botLogSourceSchema,
  botLogStatusSchema,
  botLogsTimeWindowSchema,
} from "./classifier"

export const botObservabilityOverviewInputSchema = z.object({
  workspaceId: z.string(),
  window: botLogsTimeWindowSchema.default("7d"),
  timezone: z.string().default("UTC"),
  source: botLogSourceSchema.optional(),
  provider: z.string().trim().min(1).max(120).optional(),
})
export type BotObservabilityOverviewInput = z.infer<
  typeof botObservabilityOverviewInputSchema
>

export const botObservabilityLogsInputSchema = z.object({
  workspaceId: z.string(),
  window: botLogsTimeWindowSchema.default("7d"),
  source: botLogSourceSchema.optional(),
  provider: z.string().trim().min(1).max(120).optional(),
  status: botLogStatusSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).max(5000).default(0),
})
export type BotObservabilityLogsInput = z.infer<
  typeof botObservabilityLogsInputSchema
>

export const botLogEntrySchema = z.object({
  id: z.string(),
  source: botLogSourceSchema,
  occurredAt: z.string(),
  status: botLogStatusSchema,
  reason: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  latencyMs: z.number().nullable(),
  channel: z.string().nullable(),
  conversationId: z.string().nullable(),
  sessionId: z.string().nullable(),
  messageId: z.string().nullable(),
  stepCount: z.number().int().nonnegative().nullable(),
  errorCount: z.number().int().nonnegative(),
  costUsd: z.number().nullable(),
})
export type BotLogEntry = z.infer<typeof botLogEntrySchema>

export const botObservabilitySeriesPointSchema = z.object({
  bucket: z.string(),
  total: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  recoveredCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  successCount: z.number().int().nonnegative(),
  errorRate: z.number().nonnegative(),
  avgLatencyMs: z.number().nullable(),
})
export type BotObservabilitySeriesPoint = z.infer<
  typeof botObservabilitySeriesPointSchema
>

export const botObservabilityProviderStatSchema = z.object({
  provider: z.string(),
  count: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  percentage: z.number().nonnegative(),
  avgLatencyMs: z.number().nullable(),
})
export type BotObservabilityProviderStat = z.infer<
  typeof botObservabilityProviderStatSchema
>

export const botObservabilityReasonStatSchema = z.object({
  reason: z.string(),
  status: botLogStatusSchema,
  count: z.number().int().nonnegative(),
})
export type BotObservabilityReasonStat = z.infer<
  typeof botObservabilityReasonStatSchema
>

export const botObservabilityProviderHealthSchema = z.object({
  provider: z.string(),
  integrationId: z.string().optional(),
  name: z.string().optional(),
  providerKey: z.string(),
  state: z.string(),
  usable: z.boolean(),
  reason: z.string().optional(),
  since: z.string().optional(),
})

export const botObservabilityOverviewSchema = z.object({
  window: botLogsTimeWindowSchema,
  granularity: z.enum(["hour", "day"]),
  from: z.string(),
  to: z.string(),
  kpis: z.object({
    total: z.number().int().nonnegative(),
    customerCount: z.number().int().nonnegative(),
    masterCount: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    recoveredCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    successCount: z.number().int().nonnegative(),
    technicalErrorRate: z.number().nonnegative(),
    avgLatencyMs: z.number().nullable(),
    p95LatencyMs: z.number().nullable(),
    usableProviderCount: z.number().int().nonnegative(),
    totalProviderCount: z.number().int().nonnegative(),
    providerWarning: z.boolean(),
  }),
  providerHealth: z.array(botObservabilityProviderHealthSchema),
  providerBreakdown: z.array(botObservabilityProviderStatSchema),
  topReasons: z.array(botObservabilityReasonStatSchema),
  series: z.array(botObservabilitySeriesPointSchema),
  availableProviders: z.array(z.string()),
})
export type BotObservabilityOverview = z.infer<
  typeof botObservabilityOverviewSchema
>

export const botObservabilityLogsResponseSchema = z.object({
  items: z.array(botLogEntrySchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
})
export type BotObservabilityLogsResponse = z.infer<
  typeof botObservabilityLogsResponseSchema
>

export const masterTurnDetailSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  messageId: z.string(),
  createdAt: z.string(),
  status: botLogStatusSchema,
  reason: z.string().nullable(),
  systemPromptVersion: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  durationMs: z.number().nullable(),
  stepCount: z.number().int().nonnegative(),
  costUsd: z.number().nullable(),
  route: z.object({ name: z.string(), decidedBy: z.string() }).nullable(),
  errors: z.array(
    z.object({
      provider: z.string().optional(),
      model: z.string().optional(),
      message: z.string(),
    }),
  ),
  steps: z.array(
    z.object({
      stepNumber: z.number().int().nonnegative(),
      finishReason: z.string().nullable(),
      toolNames: z.array(z.string()),
      toolErrorCount: z.number().int().nonnegative(),
    }),
  ),
})
export type MasterTurnDetail = z.infer<typeof masterTurnDetailSchema>
