import { and, type DatabaseClient, db, eq, isNull, sql } from "../../client"
import type {
  AiStyleMetrics,
  AiStyleProfileStatus,
  AiStyleRules,
  AiStyleSourceStats,
} from "../../partials/ai-style"
import { aiStyleProfileModel } from "../../schema"
import type { AiStyleProfileModel } from "../../types"

export type CreateAiStyleProfileInput = {
  workspaceId: string
  inboxId: string | null
  status: AiStyleProfileStatus
  metrics: AiStyleMetrics
  rules: AiStyleRules
  sourceStats: AiStyleSourceStats
  scanRunId?: string | null
  createdById?: string | null
}

/**
 * Thao tác persistence thuần cho `AIStyleProfile` (L1/L2 theo `inboxId` hoặc global `inboxId IS NULL`).
 */
export const aiStyleProfileRepository = {
  async findById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel | null> {
    const [row] = await tx
      .select()
      .from(aiStyleProfileModel)
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          eq(aiStyleProfileModel.id, input.id),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findByScanRunId(
    input: { workspaceId: string; scanRunId: string },
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel | null> {
    const [row] = await tx
      .select()
      .from(aiStyleProfileModel)
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          eq(aiStyleProfileModel.scanRunId, input.scanRunId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** Tìm bản `active` của đúng `inboxId`, nếu không có thì fallback về bản global (`inboxId IS NULL`). */
  async findActiveWithGlobalFallback(
    input: { workspaceId: string; inboxId: string | null },
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel | null> {
    if (input.inboxId) {
      const [inboxRow] = await tx
        .select()
        .from(aiStyleProfileModel)
        .where(
          and(
            eq(aiStyleProfileModel.workspaceId, input.workspaceId),
            eq(aiStyleProfileModel.inboxId, input.inboxId),
            eq(aiStyleProfileModel.status, "active"),
          ),
        )
        .orderBy(sql`${aiStyleProfileModel.version} DESC`)
        .limit(1)
      if (inboxRow) {
        return inboxRow
      }
    }
    const [globalRow] = await tx
      .select()
      .from(aiStyleProfileModel)
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          isNull(aiStyleProfileModel.inboxId),
          eq(aiStyleProfileModel.status, "active"),
        ),
      )
      .orderBy(sql`${aiStyleProfileModel.version} DESC`)
      .limit(1)
    return globalRow ?? null
  },

  async list(
    input: {
      workspaceId: string
      inboxId?: string | null
      includeAllScopes?: boolean
      limit?: number
    },
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel[]> {
    let scopeFilter =
      !input.includeAllScopes && input.inboxId === null
        ? isNull(aiStyleProfileModel.inboxId)
        : undefined
    if (!input.includeAllScopes && typeof input.inboxId === "string") {
      scopeFilter = eq(aiStyleProfileModel.inboxId, input.inboxId)
    }

    return await tx
      .select()
      .from(aiStyleProfileModel)
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          scopeFilter,
        ),
      )
      .orderBy(
        sql`${aiStyleProfileModel.version} DESC`,
        sql`${aiStyleProfileModel.createdAt} DESC`,
      )
      .limit(input.limit ?? 50)
  },

  /** Tạo phiên bản mới dưới advisory lock theo `(workspaceId, inboxId)` để tránh đụng số `version`. */
  async createNextVersion(
    input: CreateAiStyleProfileInput,
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel> {
    const lockKey = `ai-style-profile:${input.workspaceId}:${input.inboxId ?? "global"}`
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    )

    if (input.scanRunId) {
      const existing = await this.findByScanRunId(
        { workspaceId: input.workspaceId, scanRunId: input.scanRunId },
        tx,
      )
      if (existing) {
        return existing
      }
    }

    const scopeCond = input.inboxId
      ? eq(aiStyleProfileModel.inboxId, input.inboxId)
      : isNull(aiStyleProfileModel.inboxId)
    const [latest] = await tx
      .select({ version: aiStyleProfileModel.version })
      .from(aiStyleProfileModel)
      .where(
        and(eq(aiStyleProfileModel.workspaceId, input.workspaceId), scopeCond),
      )
      .orderBy(sql`${aiStyleProfileModel.version} DESC`)
      .limit(1)

    const nextVersion = (latest?.version ?? 0) + 1
    if (input.status === "active") {
      await tx
        .update(aiStyleProfileModel)
        .set({ status: "archived" })
        .where(
          and(
            eq(aiStyleProfileModel.workspaceId, input.workspaceId),
            scopeCond,
            eq(aiStyleProfileModel.status, "active"),
          ),
        )
    }

    const [created] = await tx
      .insert(aiStyleProfileModel)
      .values({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        version: nextVersion,
        status: input.status,
        metrics: input.metrics,
        rules: input.rules,
        sourceStats: input.sourceStats,
        scanRunId: input.scanRunId ?? null,
        createdById: input.createdById ?? null,
      })
      .returning()
    if (!created) {
      throw new Error("Failed to insert AIStyleProfile")
    }
    return created
  },

  /** Kích hoạt một phiên bản và chuyển phiên bản `active` cũ cùng phạm vi sang `archived`. */
  async activateVersion(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<AiStyleProfileModel | null> {
    const target = await this.findById(input, tx)
    if (!target) {
      return null
    }
    const lockKey = `ai-style-profile:${input.workspaceId}:${target.inboxId ?? "global"}`
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    )

    const scopeCond = target.inboxId
      ? eq(aiStyleProfileModel.inboxId, target.inboxId)
      : isNull(aiStyleProfileModel.inboxId)

    await tx
      .update(aiStyleProfileModel)
      .set({ status: "archived" })
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          scopeCond,
          eq(aiStyleProfileModel.status, "active"),
        ),
      )

    const [activated] = await tx
      .update(aiStyleProfileModel)
      .set({ status: "active" })
      .where(
        and(
          eq(aiStyleProfileModel.workspaceId, input.workspaceId),
          eq(aiStyleProfileModel.id, input.id),
        ),
      )
      .returning()
    return activated ?? null
  },
}
