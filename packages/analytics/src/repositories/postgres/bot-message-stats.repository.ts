import { db, sql } from "@inboxos.io/database/client"
// Narrow subpath, NOT the `queries` barrel: that barrel re-exports the
// contact-filter modules, which dereference schema tables at module scope
// and therefore crash any suite that mocks `@inboxos.io/database/schema`
// narrowly. Analytics only needs the one timezone helper.
import { resolvedTimezone } from "@inboxos.io/database/queries/date-bucket"
import { analyticsBotMessageEventModel } from "@inboxos.io/database/schema"
import type { EventBusMessageMetadata } from "@inboxos.io/flow-config"
import { createId } from "@inboxos.io/utils"
import { buildEventFilter } from "../../lib/event-filter"
import { logger } from "../../lib/logger"
import {
  fillBotMessageStatsDaySeries,
  fillBotMessageStatsMonthSeries,
  getUtcDayKey,
  iterateTzDays,
  shouldUseCagg,
  shouldUseMonthlyGranularity,
} from "../../lib/time-series"
import type {
  BotMessageAIProviderStats,
  BotMessageResult,
  BotMessageStats,
  FilteredTimeRangeQuery,
} from "../../schemas"
import { hasAnalyticsFilter } from "../../schemas/common"
import { BaseRepository } from "./base.repository"
import { getEventBusEventId } from "./event-bus-idempotency"

export type InsertBotMessageEventRow = EventBusMessageMetadata & {
  workspaceId: string
  messageId: string
  conversationId: string
  occurredAt: Date | string | number
  hasResponse: boolean
  responseType?: string | null
  routeType?: string | null
  result?: string | null
  aiProvider?: string | null
  channel?: string | null
  inboxId?: string | null
  source?: string | null
  metadata?: Record<string, unknown> | null
}

type BotStatsGranularity = "minute" | "hour" | "day"

/**
 * Hour reads come from the hourly cagg, which has no inbox (and no channel);
 * a filtered hour read buckets the raw table instead.
 */
const readsHourlyCagg = (
  props: FilteredTimeRangeQuery & { granularity: BotStatsGranularity },
): boolean => props.granularity === "hour" && !hasAnalyticsFilter(props)

/** Bucket of the raw-table read: hourly when it stands in for the cagg. */
const rawBucket = (granularity: BotStatsGranularity) =>
  granularity === "hour" ? sql`'1 hour'` : sql`'1 minute'`

export class BotMessageStatsRepository extends BaseRepository {
  async insertEvents(payloads: InsertBotMessageEventRow[]): Promise<void> {
    if (payloads.length === 0) {
      return
    }
    const validPayloads = payloads.filter((p) => {
      if (!(p.messageId && p.workspaceId && p.conversationId)) {
        logger.warn(
          {
            messageId: p.messageId,
            workspaceId: p.workspaceId,
            conversationId: p.conversationId,
            hasResponse: p.hasResponse,
            responseType: p.responseType,
          },
          "[bot-message-stats] dropping invalid event row",
        )
        return false
      }
      return true
    })
    if (validPayloads.length === 0) {
      return
    }
    const rows = validPayloads.map((p) => ({
      eventId: getEventBusEventId(p) ?? createId(),
      workspaceId: p.workspaceId,
      messageId: p.messageId,
      conversationId: p.conversationId,
      occurredAt:
        p.occurredAt instanceof Date
          ? p.occurredAt
          : new Date(p.occurredAt as string),
      hasResponse: p.hasResponse,
      responseType: p.responseType ?? null,
      routeType: p.routeType ?? null,
      result: p.result ?? null,
      aiProvider: p.aiProvider ?? null,
      channel: p.channel ?? null,
      inboxId: p.inboxId ?? null,
      source: p.source ?? null,
      metadata: p.metadata ?? null,
    }))
    try {
      await db
        .insert(analyticsBotMessageEventModel)
        .values(rows)
        .onConflictDoNothing()
    } catch (error) {
      logger.error(
        {
          error,
          rowCount: rows.length,
        },
        "[bot-message-stats] insertEvents failed",
      )
    }
  }

  async getMessagesByResult(
    props: FilteredTimeRangeQuery & {
      granularity: "minute" | "hour" | "day"
    },
  ): Promise<BotMessageStats[]> {
    const { granularity, workspaceId, from, to, timezone } = props
    const eventFilter = buildEventFilter(props)

    if (granularity === "day" && shouldUseMonthlyGranularity(props)) {
      const result = await db.execute(sql`
        SELECT
          time_bucket('1 month', "occurredAt" AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
          "result",
          "responseType",
          "aiProvider",
          COUNT(*)::int AS count
        FROM "AnalyticsBotMessageEvent"
        WHERE "workspaceId" = ${workspaceId}${eventFilter}
          AND "occurredAt" >= ${from}
          AND "occurredAt" <= ${to}
          AND "result" IS NOT NULL
        GROUP BY 1, 2, 3, 4
        ORDER BY 1 ASC
      `)

      const rows = mapBotMessageRows(
        workspaceId,
        result.rows as RawBotMessageRow[],
      )
      const results: BotMessageResult[] = ["success", "fallback"]
      return fillBotMessageStatsMonthSeries({ ...props, rows, results })
    }

    if (granularity === "day") {
      const query = shouldUseCagg(props)
        ? sql`
            SELECT
              time_bucket('1 day', bucket AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "result",
              "responseType",
              "aiProvider",
              SUM(count)::int AS count
            FROM analytics_bot_message_events_hourly
            WHERE "workspaceId" = ${workspaceId}
              AND bucket >= ${from}
              AND bucket <= ${to}
              AND "result" IS NOT NULL
            GROUP BY 1, 2, 3, 4
            ORDER BY 1 ASC
          `
        : sql`
            SELECT
              time_bucket('1 day', "occurredAt" AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "result",
              "responseType",
              "aiProvider",
              COUNT(*)::int AS count
            FROM "AnalyticsBotMessageEvent"
            WHERE "workspaceId" = ${workspaceId}${eventFilter}
              AND "occurredAt" >= ${from}
              AND "occurredAt" <= ${to}
              AND "result" IS NOT NULL
            GROUP BY 1, 2, 3, 4
            ORDER BY 1 ASC
          `

      const result = await db.execute(query)
      const rows = mapBotMessageRows(
        workspaceId,
        result.rows as RawBotMessageRow[],
      )
      const results: BotMessageResult[] = ["success", "fallback"]
      return fillBotMessageStatsDaySeries({ ...props, rows, results })
    }

    if (readsHourlyCagg(props)) {
      const result = await db.execute(sql`
        SELECT
          time_bucket('1 hour', bucket) AS bucket,
          "result",
          "responseType",
          "aiProvider",
          SUM(count)::int AS count
        FROM analytics_bot_message_events_hourly
        WHERE "workspaceId" = ${workspaceId}
          AND bucket >= ${from}
          AND bucket <= ${to}
          AND "result" IS NOT NULL
        GROUP BY 1, 2, 3, 4
        ORDER BY 1 ASC
      `)

      return mapBotMessageRows(workspaceId, result.rows as RawBotMessageRow[])
    }

    const result = await db.execute(sql`
      SELECT
        time_bucket(${rawBucket(granularity)}, "occurredAt") AS bucket,
        "result",
        "responseType",
        "aiProvider",
        COUNT(*)::int AS count
      FROM "AnalyticsBotMessageEvent"
      WHERE "workspaceId" = ${workspaceId}${eventFilter}
        AND "occurredAt" >= ${from}
        AND "occurredAt" <= ${to}
        AND "result" IS NOT NULL
      GROUP BY 1, 2, 3, 4
      ORDER BY 1 ASC
    `)

    return mapBotMessageRows(workspaceId, result.rows as RawBotMessageRow[])
  }

  async getMessagesWithNoResponse(
    props: FilteredTimeRangeQuery & {
      granularity: "minute" | "hour" | "day"
    },
  ): Promise<BotMessageStats[]> {
    const { granularity, workspaceId, from, to, timezone } = props
    const eventFilter = buildEventFilter(props)

    if (granularity === "day") {
      const query = shouldUseCagg(props)
        ? sql`
            SELECT
              time_bucket('1 day', bucket AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "hasResponse",
              "responseType",
              SUM(count)::int AS count
            FROM analytics_bot_message_events_hourly
            WHERE "workspaceId" = ${workspaceId}
              AND bucket >= ${from}
              AND bucket <= ${to}
              AND "hasResponse" = false
            GROUP BY 1, 2, 3
            ORDER BY 1 ASC
          `
        : sql`
            SELECT
              time_bucket('1 day', "occurredAt" AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "hasResponse",
              "responseType",
              COUNT(*)::int AS count
            FROM "AnalyticsBotMessageEvent"
            WHERE "workspaceId" = ${workspaceId}${eventFilter}
              AND "occurredAt" >= ${from}
              AND "occurredAt" <= ${to}
              AND "hasResponse" = false
            GROUP BY 1, 2, 3
            ORDER BY 1 ASC
          `

      const result = await db.execute(query)

      return (
        result.rows as {
          bucket: Date
          hasResponse: boolean
          responseType: string
          count: number
        }[]
      ).map((row) => ({
        workspaceId,
        timestamp: row.bucket,
        hasResponse: row.hasResponse,
        responseType: row.responseType as BotMessageStats["responseType"],
        aiProvider: "none" as const,
        count: Number(row.count),
      }))
    }

    if (readsHourlyCagg(props)) {
      const result = await db.execute(sql`
        SELECT
          time_bucket('1 hour', bucket) AS bucket,
          "hasResponse",
          "responseType",
          SUM(count)::int AS count
        FROM analytics_bot_message_events_hourly
        WHERE "workspaceId" = ${workspaceId}
          AND bucket >= ${from}
          AND bucket <= ${to}
          AND "hasResponse" = false
        GROUP BY 1, 2, 3
        ORDER BY 1 ASC
      `)

      return (
        result.rows as {
          bucket: Date
          hasResponse: boolean
          responseType: string
          count: number
        }[]
      ).map((row) => ({
        workspaceId,
        timestamp: row.bucket,
        hasResponse: row.hasResponse,
        responseType: row.responseType as BotMessageStats["responseType"],
        aiProvider: "none" as const,
        count: Number(row.count),
      }))
    }

    const result = await db.execute(sql`
      SELECT
        time_bucket(${rawBucket(granularity)}, "occurredAt") AS bucket,
        "hasResponse",
        "responseType",
        COUNT(*)::int AS count
      FROM "AnalyticsBotMessageEvent"
      WHERE "workspaceId" = ${workspaceId}${eventFilter}
        AND "occurredAt" >= ${from}
        AND "occurredAt" <= ${to}
        AND "hasResponse" = false
      GROUP BY 1, 2, 3
      ORDER BY 1 ASC
    `)

    return (
      result.rows as {
        bucket: Date
        hasResponse: boolean
        responseType: string
        count: number
      }[]
    ).map((row) => ({
      workspaceId,
      timestamp: row.bucket,
      hasResponse: row.hasResponse,
      responseType: row.responseType as BotMessageStats["responseType"],
      aiProvider: "none" as const,
      count: Number(row.count),
    }))
  }

  async getMessagesWithResponse(
    props: FilteredTimeRangeQuery & {
      granularity: "minute" | "hour" | "day"
    },
  ): Promise<BotMessageStats[]> {
    const { granularity, workspaceId, from, to, timezone } = props
    const eventFilter = buildEventFilter(props)

    if (granularity === "day") {
      const query = shouldUseCagg(props)
        ? sql`
            SELECT
              time_bucket('1 day', bucket AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "responseType",
              "result",
              "aiProvider",
              SUM(count)::int AS count
            FROM analytics_bot_message_events_hourly
            WHERE "workspaceId" = ${workspaceId}
              AND bucket >= ${from}
              AND bucket <= ${to}
              AND "hasResponse" = true
            GROUP BY 1, 2, 3, 4
            ORDER BY 1 ASC
          `
        : sql`
            SELECT
              time_bucket('1 day', "occurredAt" AT TIME ZONE ${resolvedTimezone(timezone)} AT TIME ZONE 'UTC') AS bucket,
              "responseType",
              "result",
              "aiProvider",
              COUNT(*)::int AS count
            FROM "AnalyticsBotMessageEvent"
            WHERE "workspaceId" = ${workspaceId}${eventFilter}
              AND "occurredAt" >= ${from}
              AND "occurredAt" <= ${to}
              AND "hasResponse" = true
            GROUP BY 1, 2, 3, 4
            ORDER BY 1 ASC
          `

      const result = await db.execute(query)
      const rows = mapBotMessageRows(
        workspaceId,
        result.rows as RawBotMessageRow[],
        true,
      )

      const byDay = new Map<string, BotMessageStats[]>()
      for (const r of rows) {
        const key = getUtcDayKey(r.timestamp)
        const existing = byDay.get(key)
        if (existing) {
          existing.push(r)
        } else {
          byDay.set(key, [r])
        }
      }

      const filled: BotMessageStats[] = []
      for (const { key } of iterateTzDays(from, to, timezone)) {
        const dayRows = byDay.get(key)
        if (dayRows) {
          filled.push(...dayRows)
        }
      }
      return filled
    }

    if (readsHourlyCagg(props)) {
      const result = await db.execute(sql`
        SELECT
          time_bucket('1 hour', bucket) AS bucket,
          "responseType",
          "result",
          "aiProvider",
          SUM(count)::int AS count
        FROM analytics_bot_message_events_hourly
        WHERE "workspaceId" = ${workspaceId}
          AND bucket >= ${from}
          AND bucket <= ${to}
          AND "hasResponse" = true
        GROUP BY 1, 2, 3, 4
        ORDER BY 1 ASC
      `)

      return mapBotMessageRows(
        workspaceId,
        result.rows as RawBotMessageRow[],
        true,
      )
    }

    const result = await db.execute(sql`
      SELECT
        time_bucket(${rawBucket(granularity)}, "occurredAt") AS bucket,
        "responseType",
        "result",
        "aiProvider",
        COUNT(*)::int AS count
      FROM "AnalyticsBotMessageEvent"
      WHERE "workspaceId" = ${workspaceId}${eventFilter}
        AND "occurredAt" >= ${from}
        AND "occurredAt" <= ${to}
        AND "hasResponse" = true
      GROUP BY 1, 2, 3, 4
      ORDER BY 1 ASC
    `)

    return mapBotMessageRows(
      workspaceId,
      result.rows as RawBotMessageRow[],
      true,
    )
  }

  async getAIProviderStats(
    props: FilteredTimeRangeQuery,
  ): Promise<BotMessageAIProviderStats[]> {
    const { workspaceId, from, to } = props
    const eventFilter = buildEventFilter(props)

    const query = shouldUseCagg(props)
      ? sql`
          SELECT
            "aiProvider",
            SUM(count)::int AS count
          FROM analytics_bot_message_events_hourly
          WHERE "workspaceId" = ${workspaceId}
            AND bucket >= ${from}
            AND bucket <= ${to}
            AND "hasResponse" = true
            AND "responseType" = 'ai_agent'
            AND "aiProvider" IS NOT NULL
            AND "aiProvider" != 'none'
          GROUP BY "aiProvider"
          ORDER BY count DESC
        `
      : sql`
          SELECT
            "aiProvider",
            COUNT(*)::int AS count
          FROM "AnalyticsBotMessageEvent"
          WHERE "workspaceId" = ${workspaceId}${eventFilter}
            AND "occurredAt" >= ${from}
            AND "occurredAt" <= ${to}
            AND "hasResponse" = true
            AND "responseType" = 'ai_agent'
            AND "aiProvider" IS NOT NULL
            AND "aiProvider" != 'none'
          GROUP BY "aiProvider"
          ORDER BY count DESC
        `

    const result = await db.execute(query)
    const rows = result.rows as { aiProvider: string; count: number }[]
    const total = rows.reduce((sum, row) => sum + Number(row.count), 0)

    return rows.map((row) => ({
      aiProvider: row.aiProvider as BotMessageAIProviderStats["aiProvider"],
      count: Number(row.count),
      percentage: total > 0 ? (Number(row.count) / total) * 100 : 0,
    }))
  }

  /**
   * Trả về thống kê tổng hợp (số lượng theo result/fallbackReason/provider và độ trễ)
   * trong khoảng thời gian giới hạn để phục vụ dashboard CB-85.
   */
  async getTelemetrySummaryRows(props: {
    workspaceId: string
    from: Date
    to: Date
    timezone?: string
    granularity: "hour" | "day"
    provider?: string
  }): Promise<{
    buckets: {
      bucket: Date
      result: string | null
      fallbackReason: string | null
      aiProvider: string | null
      count: number
      latencySumMs: number
      latencyCount: number
    }[]
    latencyStats: {
      avgLatencyMs: number | null
      p95LatencyMs: number | null
      sampleCount: number
    }
  }> {
    const { workspaceId, from, to, timezone, granularity, provider } = props
    const providerFilter = provider
      ? sql` AND "aiProvider" = ${provider}`
      : sql``
    const bucketUnit = granularity === "hour" ? sql`'1 hour'` : sql`'1 day'`
    const tz = resolvedTimezone(timezone ?? "UTC")

    const [bucketRes, latencyRes] = await Promise.all([
      db.execute(sql`
        SELECT
          time_bucket(${bucketUnit}, "occurredAt" AT TIME ZONE ${tz} AT TIME ZONE 'UTC') AS bucket,
          "result",
          "metadata"->>'fallbackReason' AS "fallbackReason",
          "aiProvider",
          COUNT(*)::int AS count,
          COALESCE(SUM(CASE
            WHEN jsonb_typeof("metadata"->'latency') = 'number'
            THEN ("metadata"->>'latency')::double precision
            ELSE 0
          END), 0)::double precision AS "latencySumMs",
          COUNT(CASE
            WHEN jsonb_typeof("metadata"->'latency') = 'number'
            THEN 1
            ELSE NULL
          END)::int AS "latencyCount"
        FROM "AnalyticsBotMessageEvent"
        WHERE "workspaceId" = ${workspaceId}
          AND "occurredAt" >= ${from}
          AND "occurredAt" <= ${to}
          ${providerFilter}
        GROUP BY 1, 2, 3, 4
        ORDER BY 1 ASC
      `),
      db.execute(sql`
        SELECT
          AVG(("metadata"->>'latency')::double precision) AS "avgLatencyMs",
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ("metadata"->>'latency')::double precision) AS "p95LatencyMs",
          COUNT(*)::int AS "sampleCount"
        FROM "AnalyticsBotMessageEvent"
        WHERE "workspaceId" = ${workspaceId}
          AND "occurredAt" >= ${from}
          AND "occurredAt" <= ${to}
          ${providerFilter}
          AND jsonb_typeof("metadata"->'latency') = 'number'
          AND ("metadata"->>'latency')::double precision > 0
      `),
    ])

    const bucketRows = bucketRes.rows as {
      bucket: Date | string
      result: string | null
      fallbackReason: string | null
      aiProvider: string | null
      count: number | string
      latencySumMs: number | string
      latencyCount: number | string
    }[]

    const latRow = (latencyRes.rows[0] ?? {}) as {
      avgLatencyMs?: number | string | null
      p95LatencyMs?: number | string | null
      sampleCount?: number | string | null
    }

    return {
      buckets: bucketRows.map((row) => ({
        bucket: row.bucket instanceof Date ? row.bucket : new Date(row.bucket),
        result: row.result,
        fallbackReason: row.fallbackReason,
        aiProvider: row.aiProvider,
        count: Number(row.count),
        latencySumMs: Number(row.latencySumMs),
        latencyCount: Number(row.latencyCount),
      })),
      latencyStats: {
        avgLatencyMs:
          latRow.avgLatencyMs == null ? null : Number(latRow.avgLatencyMs),
        p95LatencyMs:
          latRow.p95LatencyMs == null ? null : Number(latRow.p95LatencyMs),
        sampleCount: Number(latRow.sampleCount ?? 0),
      },
    }
  }

  /**
   * Trả về các sự kiện bot gần nhất trong khoảng thời gian giới hạn để hợp nhất vào bảng log.
   */
  async listRecentTelemetryEvents(props: {
    workspaceId: string
    from: Date
    to: Date
    provider?: string
    limit: number
  }): Promise<
    {
      eventId: string
      messageId: string
      conversationId: string
      occurredAt: Date
      hasResponse: boolean
      responseType: string | null
      routeType: string | null
      result: string | null
      aiProvider: string | null
      channel: string | null
      metadata: Record<string, unknown> | null
    }[]
  > {
    const { workspaceId, from, to, provider, limit } = props
    const providerFilter = provider
      ? sql` AND "aiProvider" = ${provider}`
      : sql``

    const result = await db.execute(sql`
      SELECT
        "eventId",
        "messageId",
        "conversationId",
        "occurredAt",
        "hasResponse",
        "responseType",
        "routeType",
        "result",
        "aiProvider",
        "channel",
        "metadata"
      FROM "AnalyticsBotMessageEvent"
      WHERE "workspaceId" = ${workspaceId}
        AND "occurredAt" >= ${from}
        AND "occurredAt" <= ${to}
        ${providerFilter}
      ORDER BY "occurredAt" DESC
      LIMIT ${limit}
    `)

    const rows = result.rows as {
      eventId: string
      messageId: string
      conversationId: string
      occurredAt: Date | string
      hasResponse: boolean
      responseType: string | null
      routeType: string | null
      result: string | null
      aiProvider: string | null
      channel: string | null
      metadata: Record<string, unknown> | null
    }[]

    return rows.map((row) => ({
      eventId: row.eventId,
      messageId: String(row.messageId),
      conversationId: String(row.conversationId),
      occurredAt:
        row.occurredAt instanceof Date
          ? row.occurredAt
          : new Date(row.occurredAt),
      hasResponse: Boolean(row.hasResponse),
      responseType: row.responseType,
      routeType: row.routeType,
      result: row.result,
      aiProvider: row.aiProvider,
      channel: row.channel,
      metadata: row.metadata ?? null,
    }))
  }
}

type RawBotMessageRow = {
  bucket: Date
  result?: string
  responseType?: string
  aiProvider?: string
  count: number
}

function mapBotMessageRows(
  workspaceId: string,
  rows: RawBotMessageRow[],
  hasResponse = true,
): BotMessageStats[] {
  return rows.map((row) => ({
    workspaceId,
    timestamp: row.bucket,
    hasResponse,
    responseType: (row.responseType ??
      "none") as BotMessageStats["responseType"],
    result: (row.result ?? undefined) as BotMessageStats["result"],
    aiProvider: row.aiProvider ?? "none",
    count: Number(row.count),
  }))
}

export const botMessageStatsRepository = new BotMessageStatsRepository()
