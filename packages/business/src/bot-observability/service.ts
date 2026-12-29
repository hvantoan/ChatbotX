import { botMessageAnalyticsService } from "@inboxos.io/analytics"
import { db, sql } from "@inboxos.io/database/client"
import type { MasterAgentTurnTrace } from "@inboxos.io/database/partials"
import { aiProviderHealthService } from "../ai-provider-health"
import { notFoundException } from "../errors"
import {
  type BotLogStatus,
  type BotLogsTimeWindow,
  classifyBotMessageEvent,
  classifyMasterAgentTurn,
  computePercentile,
} from "./classifier"
import type {
  BotLogEntry,
  BotObservabilityLogsInput,
  BotObservabilityLogsResponse,
  BotObservabilityOverview,
  BotObservabilityOverviewInput,
  BotObservabilityProviderStat,
  BotObservabilityReasonStat,
  BotObservabilitySeriesPoint,
  MasterTurnDetail,
} from "./types"

const WINDOW_MS: Record<BotLogsTimeWindow, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
}

const MAX_MASTER_SUMMARY_ROWS = 2000

const resolveWindowRange = (window: BotLogsTimeWindow, now = new Date()) => {
  const from = new Date(now.getTime() - WINDOW_MS[window])
  const granularity: "hour" | "day" = window === "24h" ? "hour" : "day"
  return { from, to: now, granularity }
}

const formatBucketKey = (
  date: Date,
  granularity: "hour" | "day",
  timezone: string,
): string => {
  const safeTz = (() => {
    try {
      Intl.DateTimeFormat("en-US", { timeZone: timezone })
      return timezone
    } catch {
      return "UTC"
    }
  })()
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(granularity === "hour" ? { hour: "2-digit", hour12: false } : {}),
  }).formatToParts(date)
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "00"
  if (granularity === "hour") {
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:00`
  }
  return `${get("year")}-${get("month")}-${get("day")}`
}

const parseMasterErrors = (
  raw: unknown,
): { provider?: string; model?: string; message: string }[] => {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === "object"),
    )
    .map((entry) => ({
      ...(typeof entry.provider === "string"
        ? { provider: entry.provider }
        : {}),
      ...(typeof entry.model === "string" ? { model: entry.model } : {}),
      message:
        typeof entry.message === "string" ? entry.message : "Unknown error",
    }))
}

const readMetadataNumber = (
  metadata: Record<string, unknown> | null,
  key: string,
): number | null => {
  if (!metadata) {
    return null
  }
  const value = metadata[key]
  if (typeof value === "number" && Number.isFinite(value)) {
    return value
  }
  return null
}

const readMetadataString = (
  metadata: Record<string, unknown> | null,
  key: string,
): string | null => {
  if (!metadata) {
    return null
  }
  const value = metadata[key]
  return typeof value === "string" ? value : null
}

type MasterSummaryRow = {
  id: string
  sessionId: string
  messageId: string
  createdAt: Date
  messageStatus: string | null
  hasOutput: boolean
  provider: string | null
  model: string | null
  durationMs: number | null
  stepCount: number | null
  costUsd: number | null
  errors: unknown
}

const fetchMasterSummaryRows = async (props: {
  workspaceId: string
  from: Date
  to: Date
  provider?: string
  limit: number
}): Promise<MasterSummaryRow[]> => {
  const providerFilter = props.provider
    ? sql` AND t."trace"->>'provider' = ${props.provider}`
    : sql``

  const result = await db.execute(sql`
    SELECT
      t."id",
      t."sessionId",
      t."messageId",
      t."createdAt",
      m."status" AS "messageStatus",
      (COALESCE(LENGTH(m."content"), 0) > 0 AND m."status" != 'failed') AS "hasOutput",
      t."trace"->>'provider' AS "provider",
      t."trace"->>'model' AS "model",
      CASE
        WHEN jsonb_typeof(t."trace"->'durationMs') = 'number'
        THEN (t."trace"->>'durationMs')::double precision
        ELSE NULL
      END AS "durationMs",
      CASE
        WHEN jsonb_typeof(t."trace"->'stepCount') = 'number'
        THEN (t."trace"->>'stepCount')::int
        ELSE NULL
      END AS "stepCount",
      CASE
        WHEN jsonb_typeof(t."trace"->'costUsd') = 'number'
        THEN (t."trace"->>'costUsd')::double precision
        ELSE NULL
      END AS "costUsd",
      t."trace"->'errors' AS "errors"
    FROM "MasterAgentTurnTrace" t
    LEFT JOIN "MasterAgentMessage" m
      ON m."id" = t."messageId" AND m."workspaceId" = t."workspaceId"
    WHERE t."workspaceId" = ${props.workspaceId}
      AND t."createdAt" >= ${props.from}
      AND t."createdAt" <= ${props.to}
      ${providerFilter}
    ORDER BY t."createdAt" DESC
    LIMIT ${props.limit}
  `)

  const rows = result.rows as {
    id: string
    sessionId: string
    messageId: string
    createdAt: Date | string
    messageStatus: string | null
    hasOutput: boolean | null
    provider: string | null
    model: string | null
    durationMs: number | string | null
    stepCount: number | string | null
    costUsd: number | string | null
    errors: unknown
  }[]

  return rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.sessionId),
    messageId: String(row.messageId),
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    messageStatus: row.messageStatus,
    hasOutput: Boolean(row.hasOutput),
    provider: row.provider,
    model: row.model,
    durationMs: row.durationMs == null ? null : Number(row.durationMs),
    stepCount: row.stepCount == null ? null : Number(row.stepCount),
    costUsd: row.costUsd == null ? null : Number(row.costUsd),
    errors: row.errors,
  }))
}

type SeriesAccumulator = {
  total: number
  errorCount: number
  recoveredCount: number
  skippedCount: number
  successCount: number
  latencySumMs: number
  latencyCount: number
}

const emptySeriesAccumulator = (): SeriesAccumulator => ({
  total: 0,
  errorCount: 0,
  recoveredCount: 0,
  skippedCount: 0,
  successCount: 0,
  latencySumMs: 0,
  latencyCount: 0,
})

const addToAccumulator = (
  acc: SeriesAccumulator,
  status: BotLogStatus,
  count: number,
  latencySumMs: number,
  latencyCount: number,
) => {
  acc.total += count
  if (status === "error") {
    acc.errorCount += count
  } else if (status === "recovered") {
    acc.recoveredCount += count
  } else if (status === "skipped") {
    acc.skippedCount += count
  } else {
    acc.successCount += count
  }
  acc.latencySumMs += latencySumMs
  acc.latencyCount += latencyCount
}

/**
 * Dịch vụ quan sát bot hợp nhất cho CB-85: kết hợp `AnalyticsBotMessageEvent`,
 * `MasterAgentTurnTrace` và trạng thái sức khỏe realtime từ Redis mà không tạo
 * bảng log mới.
 */
class BotObservabilityService {
  async getOverview(
    input: BotObservabilityOverviewInput,
  ): Promise<BotObservabilityOverview> {
    const { from, to, granularity } = resolveWindowRange(input.window)
    const includeCustomer = !input.source || input.source === "customer"
    const includeMaster = !input.source || input.source === "master"

    const [customerData, masterRows, health] = await Promise.all([
      includeCustomer
        ? botMessageAnalyticsService.getTelemetrySummaryRows({
            workspaceId: input.workspaceId,
            from,
            to,
            timezone: input.timezone,
            granularity,
            provider: input.provider,
          })
        : Promise.resolve({
            buckets: [],
            latencyStats: {
              avgLatencyMs: null,
              p95LatencyMs: null,
              sampleCount: 0,
            },
          }),
      includeMaster
        ? fetchMasterSummaryRows({
            workspaceId: input.workspaceId,
            from,
            to,
            provider: input.provider,
            limit: MAX_MASTER_SUMMARY_ROWS,
          })
        : Promise.resolve([]),
      aiProviderHealthService.getOverview({ workspaceId: input.workspaceId }),
    ])

    const seriesMap = new Map<string, SeriesAccumulator>()
    const providerMap = new Map<
      string,
      {
        count: number
        errorCount: number
        latencySumMs: number
        latencyCount: number
      }
    >()
    const reasonMap = new Map<string, { status: BotLogStatus; count: number }>()
    const providerSet = new Set<string>()
    for (const p of health.providers) {
      providerSet.add(p.provider)
    }

    const totalAcc = emptySeriesAccumulator()
    let customerCount = 0
    let masterCount = 0
    const masterPositiveLatencies: number[] = []

    const trackProvider = (
      provider: string | null,
      status: BotLogStatus,
      count: number,
      latencySumMs: number,
      latencyCount: number,
    ) => {
      if (!provider || provider === "none") {
        return
      }
      providerSet.add(provider)
      const existing = providerMap.get(provider) ?? {
        count: 0,
        errorCount: 0,
        latencySumMs: 0,
        latencyCount: 0,
      }
      existing.count += count
      if (status === "error") {
        existing.errorCount += count
      }
      existing.latencySumMs += latencySumMs
      existing.latencyCount += latencyCount
      providerMap.set(provider, existing)
    }

    const trackReason = (
      reason: string | null,
      status: BotLogStatus,
      count: number,
    ) => {
      if (!reason || status === "success") {
        return
      }
      const key = `${status}:${reason}`
      const existing = reasonMap.get(key) ?? { status, count: 0 }
      existing.count += count
      reasonMap.set(key, existing)
    }

    for (const row of customerData.buckets) {
      const classified = classifyBotMessageEvent({
        result: row.result,
        fallbackReason: row.fallbackReason,
      })
      const bucketKey = formatBucketKey(row.bucket, granularity, "UTC")
      const bucketAcc = seriesMap.get(bucketKey) ?? emptySeriesAccumulator()
      addToAccumulator(
        bucketAcc,
        classified.status,
        row.count,
        row.latencySumMs,
        row.latencyCount,
      )
      seriesMap.set(bucketKey, bucketAcc)
      addToAccumulator(
        totalAcc,
        classified.status,
        row.count,
        row.latencySumMs,
        row.latencyCount,
      )
      customerCount += row.count
      trackProvider(
        row.aiProvider,
        classified.status,
        row.count,
        row.latencySumMs,
        row.latencyCount,
      )
      trackReason(classified.reason, classified.status, row.count)
    }

    for (const row of masterRows) {
      const errors = parseMasterErrors(row.errors)
      const classified = classifyMasterAgentTurn({
        errors,
        messageStatus: row.messageStatus,
        hasAssistantOutput: row.hasOutput,
      })
      const latency = row.durationMs && row.durationMs > 0 ? row.durationMs : 0
      const hasLatency = latency > 0 ? 1 : 0
      if (hasLatency) {
        masterPositiveLatencies.push(latency)
      }
      const bucketKey = formatBucketKey(
        row.createdAt,
        granularity,
        input.timezone,
      )
      const bucketAcc = seriesMap.get(bucketKey) ?? emptySeriesAccumulator()
      addToAccumulator(bucketAcc, classified.status, 1, latency, hasLatency)
      seriesMap.set(bucketKey, bucketAcc)
      addToAccumulator(totalAcc, classified.status, 1, latency, hasLatency)
      masterCount += 1
      trackProvider(row.provider, classified.status, 1, latency, hasLatency)
      trackReason(classified.reason, classified.status, 1)
    }

    const totalProviderHits = Array.from(providerMap.values()).reduce(
      (sum, entry) => sum + entry.count,
      0,
    )
    const providerBreakdown: BotObservabilityProviderStat[] = Array.from(
      providerMap.entries(),
    )
      .map(([provider, entry]) => ({
        provider,
        count: entry.count,
        errorCount: entry.errorCount,
        percentage:
          totalProviderHits > 0
            ? Math.round((entry.count / totalProviderHits) * 1000) / 10
            : 0,
        avgLatencyMs:
          entry.latencyCount > 0
            ? Math.round(entry.latencySumMs / entry.latencyCount)
            : null,
      }))
      .sort((a, b) => b.count - a.count)

    const topReasons: BotObservabilityReasonStat[] = Array.from(
      reasonMap.entries(),
    )
      .map(([key, entry]) => ({
        reason: key.slice(entry.status.length + 1),
        status: entry.status,
        count: entry.count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)

    const series: BotObservabilitySeriesPoint[] = Array.from(
      seriesMap.entries(),
    )
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucket, acc]) => ({
        bucket,
        total: acc.total,
        errorCount: acc.errorCount,
        recoveredCount: acc.recoveredCount,
        skippedCount: acc.skippedCount,
        successCount: acc.successCount,
        errorRate:
          acc.total > 0
            ? Math.round((acc.errorCount / acc.total) * 1000) / 10
            : 0,
        avgLatencyMs:
          acc.latencyCount > 0
            ? Math.round(acc.latencySumMs / acc.latencyCount)
            : null,
      }))

    const avgLatencyMs =
      totalAcc.latencyCount > 0
        ? Math.round(totalAcc.latencySumMs / totalAcc.latencyCount)
        : null

    const masterP95 = computePercentile(masterPositiveLatencies, 0.95)
    const customerP95 = customerData.latencyStats.p95LatencyMs
    const p95Candidates = [customerP95, masterP95].filter(
      (value): value is number => value != null && Number.isFinite(value),
    )
    const p95LatencyMs =
      p95Candidates.length > 0 ? Math.round(Math.max(...p95Candidates)) : null

    const technicalErrorRate =
      totalAcc.total > 0
        ? Math.round((totalAcc.errorCount / totalAcc.total) * 1000) / 10
        : 0

    return {
      window: input.window,
      granularity,
      from: from.toISOString(),
      to: to.toISOString(),
      kpis: {
        total: totalAcc.total,
        customerCount,
        masterCount,
        errorCount: totalAcc.errorCount,
        recoveredCount: totalAcc.recoveredCount,
        skippedCount: totalAcc.skippedCount,
        successCount: totalAcc.successCount,
        technicalErrorRate,
        avgLatencyMs,
        p95LatencyMs,
        usableProviderCount: health.usableCount,
        totalProviderCount: health.providers.length,
        providerWarning: health.warning,
      },
      providerHealth: health.providers,
      providerBreakdown,
      topReasons,
      series,
      availableProviders: Array.from(providerSet).sort(),
    }
  }

  async listLogs(
    input: BotObservabilityLogsInput,
  ): Promise<BotObservabilityLogsResponse> {
    const { from, to } = resolveWindowRange(input.window)
    const fetchWindow = Math.min(2000, input.offset + input.limit + 200)
    const includeCustomer = !input.source || input.source === "customer"
    const includeMaster = !input.source || input.source === "master"

    const [customerEvents, masterRows] = await Promise.all([
      includeCustomer
        ? botMessageAnalyticsService.listRecentTelemetryEvents({
            workspaceId: input.workspaceId,
            from,
            to,
            provider: input.provider,
            limit: fetchWindow,
          })
        : Promise.resolve([]),
      includeMaster
        ? fetchMasterSummaryRows({
            workspaceId: input.workspaceId,
            from,
            to,
            provider: input.provider,
            limit: fetchWindow,
          })
        : Promise.resolve([]),
    ])

    const customerEntries: BotLogEntry[] = customerEvents.map((event) => {
      const classified = classifyBotMessageEvent({
        result: event.result,
        hasResponse: event.hasResponse,
        fallbackReason: readMetadataString(event.metadata, "fallbackReason"),
      })
      return {
        id: `customer:${event.eventId}`,
        source: "customer",
        occurredAt: event.occurredAt.toISOString(),
        status: classified.status,
        reason: classified.reason,
        provider:
          event.aiProvider && event.aiProvider !== "none"
            ? event.aiProvider
            : null,
        model: null,
        latencyMs: readMetadataNumber(event.metadata, "latency"),
        channel: event.channel,
        conversationId: event.conversationId,
        sessionId: null,
        messageId: event.messageId,
        stepCount: null,
        errorCount: classified.status === "error" ? 1 : 0,
        costUsd: null,
      }
    })

    const masterEntries: BotLogEntry[] = masterRows.map((row) => {
      const errors = parseMasterErrors(row.errors)
      const classified = classifyMasterAgentTurn({
        errors,
        messageStatus: row.messageStatus,
        hasAssistantOutput: row.hasOutput,
      })
      return {
        id: row.id,
        source: "master",
        occurredAt: row.createdAt.toISOString(),
        status: classified.status,
        reason: classified.reason,
        provider: row.provider,
        model: row.model,
        latencyMs: row.durationMs,
        channel: null,
        conversationId: null,
        sessionId: row.sessionId,
        messageId: row.messageId,
        stepCount: row.stepCount,
        errorCount: errors.length,
        costUsd: row.costUsd,
      }
    })

    const merged = [...customerEntries, ...masterEntries]
      .filter((entry) => (input.status ? entry.status === input.status : true))
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))

    const items = merged.slice(input.offset, input.offset + input.limit)
    return {
      items,
      total: merged.length,
      limit: input.limit,
      offset: input.offset,
      hasMore: input.offset + items.length < merged.length,
    }
  }

  /**
   * Trả về chi tiết an toàn của một lượt Master Agent (không trả nội dung tin nhắn thô
   * hoặc tham số tool nhạy cảm).
   */
  async getMasterTurnDetail(input: {
    workspaceId: string
    id: string
  }): Promise<MasterTurnDetail> {
    const result = await db.execute(sql`
      SELECT
        t."id",
        t."sessionId",
        t."messageId",
        t."createdAt",
        m."status" AS "messageStatus",
        (COALESCE(LENGTH(m."content"), 0) > 0 AND m."status" != 'failed') AS "hasOutput",
        t."trace"
      FROM "MasterAgentTurnTrace" t
      LEFT JOIN "MasterAgentMessage" m
        ON m."id" = t."messageId" AND m."workspaceId" = t."workspaceId"
      WHERE t."workspaceId" = ${input.workspaceId}
        AND t."id" = ${input.id}
      LIMIT 1
    `)

    const row = result.rows[0] as
      | {
          id: string
          sessionId: string
          messageId: string
          createdAt: Date | string
          messageStatus: string | null
          hasOutput: boolean | null
          trace: MasterAgentTurnTrace
        }
      | undefined

    if (!row) {
      throw notFoundException("Master agent turn trace not found")
    }

    const trace = row.trace
    const errors = parseMasterErrors(trace.errors)
    const classified = classifyMasterAgentTurn({
      errors,
      messageStatus: row.messageStatus,
      hasAssistantOutput: Boolean(row.hasOutput),
    })

    const steps = Array.isArray(trace.steps)
      ? trace.steps.map((step) => ({
          stepNumber: step.stepNumber,
          finishReason: step.finishReason ?? null,
          toolNames: Array.isArray(step.toolCalls)
            ? step.toolCalls.map((call) => call.toolName)
            : [],
          toolErrorCount: Array.isArray(step.toolCalls)
            ? step.toolCalls.filter((call) => Boolean(call.error)).length
            : 0,
        }))
      : []

    return {
      id: String(row.id),
      sessionId: String(row.sessionId),
      messageId: String(row.messageId),
      createdAt: (row.createdAt instanceof Date
        ? row.createdAt
        : new Date(row.createdAt)
      ).toISOString(),
      status: classified.status,
      reason: classified.reason,
      systemPromptVersion: trace.systemPromptVersion,
      provider: trace.provider,
      model: trace.model,
      durationMs: trace.durationMs,
      stepCount: trace.stepCount,
      costUsd: trace.costUsd,
      route: trace.route,
      errors,
      steps,
    }
  }
}

export const botObservabilityService = new BotObservabilityService()
