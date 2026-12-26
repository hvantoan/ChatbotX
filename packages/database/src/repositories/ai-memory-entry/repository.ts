import {
  and,
  cosineDistance,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from "../../client"
import {
  AI_MEMORY_MAX_ACTIVE_PER_SCOPE,
  type AiMemorySource,
  type AiMemoryStatus,
} from "../../partials/ai-style"
import { aiMemoryEntryModel } from "../../schema"
import type { AiMemoryEntryModel } from "../../types"

export type RankedAiMemoryEntry = Omit<AiMemoryEntryModel, "embedding"> & {
  similarity: number
  score: number
}

export type InsertAiMemoryInput = {
  workspaceId: string
  inboxId: string | null
  source: AiMemorySource
  status: AiMemoryStatus
  sourceRefId?: string | null
  tag?: string | null
  customerText: string
  replyBubbles: string[]
  embedding: number[]
  embeddingProvider: string
  embeddingModelId: string
  confidence: number
  hitCount?: number
  lastVerifiedAt?: Date | null
}

const getMetadataColumns = () => ({
  id: aiMemoryEntryModel.id,
  createdAt: aiMemoryEntryModel.createdAt,
  updatedAt: aiMemoryEntryModel.updatedAt,
  workspaceId: aiMemoryEntryModel.workspaceId,
  inboxId: aiMemoryEntryModel.inboxId,
  source: aiMemoryEntryModel.source,
  status: aiMemoryEntryModel.status,
  sourceRefId: aiMemoryEntryModel.sourceRefId,
  tag: aiMemoryEntryModel.tag,
  customerText: aiMemoryEntryModel.customerText,
  replyBubbles: aiMemoryEntryModel.replyBubbles,
  embeddingProvider: aiMemoryEntryModel.embeddingProvider,
  embeddingModelId: aiMemoryEntryModel.embeddingModelId,
  confidence: aiMemoryEntryModel.confidence,
  hitCount: aiMemoryEntryModel.hitCount,
  lastVerifiedAt: aiMemoryEntryModel.lastVerifiedAt,
})

/**
 * Thao tác persistence và vector search thuần cho `AIMemoryEntry` (L2 Incremental RAG).
 * Mọi truy vấn vector đều bắt buộc khớp `(workspaceId, embeddingProvider, embeddingModelId)`.
 */
export const aiMemoryEntryRepository = {
  async findBySourceRef(
    input: {
      workspaceId: string
      source: AiMemorySource
      sourceRefId: string
    },
    tx: DatabaseClient = db,
  ): Promise<AiMemoryEntryModel | null> {
    const [row] = await tx
      .select()
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          eq(aiMemoryEntryModel.source, input.source),
          eq(aiMemoryEntryModel.sourceRefId, input.sourceRefId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** Tìm mẫu `active` gần nhất cùng scope và cùng không gian vector để dedup/override. */
  async findNearestForDedup(
    input: {
      workspaceId: string
      inboxId: string | null
      embedding: number[]
      embeddingProvider: string
      embeddingModelId: string
    },
    tx: DatabaseClient = db,
  ): Promise<
    (Omit<AiMemoryEntryModel, "embedding"> & { similarity: number }) | null
  > {
    const distance = cosineDistance(
      aiMemoryEntryModel.embedding,
      input.embedding,
    )
    const similarity = sql<number>`(1 - (${distance}))`
    const scopeCond = input.inboxId
      ? eq(aiMemoryEntryModel.inboxId, input.inboxId)
      : isNull(aiMemoryEntryModel.inboxId)

    const [row] = await tx
      .select({
        ...getMetadataColumns(),
        similarity,
      })
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          scopeCond,
          eq(aiMemoryEntryModel.embeddingProvider, input.embeddingProvider),
          eq(aiMemoryEntryModel.embeddingModelId, input.embeddingModelId),
          eq(aiMemoryEntryModel.status, "active"),
        ),
      )
      .orderBy(sql`${distance} ASC`)
      .limit(1)
    if (!row) {
      return null
    }
    return { ...row, similarity: Number(row.similarity) }
  },

  /** Truy xuất ứng viên từ đúng `inboxId` và mẫu global `inboxId IS NULL`, không bao giờ kéo chéo inbox riêng tư khác. */
  async retrieveRanked(
    input: {
      workspaceId: string
      inboxId: string | null
      embedding: number[]
      embeddingProvider: string
      embeddingModelId: string
      minSimilarity: number
      limit?: number
    },
    tx: DatabaseClient = db,
  ): Promise<RankedAiMemoryEntry[]> {
    const limit = Math.max(1, Math.min(input.limit ?? 4, 10))
    const candidateLimit = limit * 3
    const distance = cosineDistance(
      aiMemoryEntryModel.embedding,
      input.embedding,
    )
    const similarity = sql<number>`(1 - (${distance}))`
    const scopeCond = input.inboxId
      ? or(
          eq(aiMemoryEntryModel.inboxId, input.inboxId),
          isNull(aiMemoryEntryModel.inboxId),
        )
      : isNull(aiMemoryEntryModel.inboxId)

    const rows = await tx
      .select({
        ...getMetadataColumns(),
        similarity,
      })
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          scopeCond,
          eq(aiMemoryEntryModel.embeddingProvider, input.embeddingProvider),
          eq(aiMemoryEntryModel.embeddingModelId, input.embeddingModelId),
          eq(aiMemoryEntryModel.status, "active"),
        ),
      )
      .orderBy(sql`${distance} ASC`)
      .limit(candidateLimit)

    return rows
      .map((row) => {
        const sim = Number(row.similarity)
        const boost =
          input.inboxId && row.inboxId === input.inboxId ? 1.15 : 0.95
        return {
          ...row,
          similarity: sim,
          score: sim * row.confidence * boost,
        }
      })
      .filter((row) => row.similarity >= input.minSimilarity)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  },

  async insert(
    input: InsertAiMemoryInput,
    tx: DatabaseClient = db,
  ): Promise<AiMemoryEntryModel | null> {
    const [row] = await tx
      .insert(aiMemoryEntryModel)
      .values({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        source: input.source,
        status: input.status,
        sourceRefId: input.sourceRefId ?? null,
        tag: input.tag ?? null,
        customerText: input.customerText,
        replyBubbles: input.replyBubbles,
        embedding: input.embedding,
        embeddingProvider: input.embeddingProvider,
        embeddingModelId: input.embeddingModelId,
        confidence: input.confidence,
        hitCount: input.hitCount ?? 0,
        lastVerifiedAt: input.lastVerifiedAt ?? new Date(),
      })
      .onConflictDoNothing()
      .returning()
    return row ?? null
  },

  async overrideExisting(
    input: {
      workspaceId: string
      id: string
      source: AiMemorySource
      sourceRefId?: string | null
      tag?: string | null
      replyBubbles: string[]
      confidence: number
      verifiedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<AiMemoryEntryModel | null> {
    const [row] = await tx
      .update(aiMemoryEntryModel)
      .set({
        source: input.source,
        sourceRefId: input.sourceRefId ?? null,
        tag: input.tag ?? null,
        replyBubbles: input.replyBubbles,
        confidence: input.confidence,
        lastVerifiedAt: input.verifiedAt ?? new Date(),
      })
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          eq(aiMemoryEntryModel.id, input.id),
        ),
      )
      .returning()
    return row ?? null
  },

  async incrementHit(
    input: {
      workspaceId: string
      id: string
      verifiedAt?: Date
      confidenceBoost?: number
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    const boost = input.confidenceBoost ?? 0
    await tx
      .update(aiMemoryEntryModel)
      .set({
        hitCount: sql`${aiMemoryEntryModel.hitCount} + 1`,
        confidence:
          boost > 0
            ? sql`LEAST(1.0, ${aiMemoryEntryModel.confidence} + ${boost})`
            : aiMemoryEntryModel.confidence,
        lastVerifiedAt: input.verifiedAt ?? new Date(),
      })
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          eq(aiMemoryEntryModel.id, input.id),
        ),
      )
  },

  /** Giới hạn số lượng mẫu active trên mỗi scope để bảo vệ RAM của HNSW index. */
  async evictOverflow(
    input: {
      workspaceId: string
      inboxId: string | null
      maxActive?: number
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const maxActive = input.maxActive ?? AI_MEMORY_MAX_ACTIVE_PER_SCOPE
    const scopeCond = input.inboxId
      ? eq(aiMemoryEntryModel.inboxId, input.inboxId)
      : isNull(aiMemoryEntryModel.inboxId)

    const overflowRows = await tx
      .select({ id: aiMemoryEntryModel.id })
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          scopeCond,
          eq(aiMemoryEntryModel.status, "active"),
        ),
      )
      .orderBy(
        sql`${aiMemoryEntryModel.confidence} DESC`,
        sql`${aiMemoryEntryModel.hitCount} DESC`,
        sql`${aiMemoryEntryModel.lastVerifiedAt} DESC NULLS LAST`,
      )
      .offset(maxActive)
      .limit(100)

    if (overflowRows.length === 0) {
      return 0
    }
    const ids = overflowRows.map((row) => row.id)
    const archived = await tx
      .update(aiMemoryEntryModel)
      .set({ status: "archived" })
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          inArray(aiMemoryEntryModel.id, ids),
        ),
      )
      .returning({ id: aiMemoryEntryModel.id })
    return archived.length
  },

  async list(
    input: {
      workspaceId: string
      inboxId?: string | null
      source?: AiMemorySource
      status?: AiMemoryStatus
      limit?: number
      offset?: number
    },
    tx: DatabaseClient = db,
  ): Promise<Omit<AiMemoryEntryModel, "embedding">[]> {
    let scopeCond =
      input.inboxId === null ? isNull(aiMemoryEntryModel.inboxId) : undefined
    if (typeof input.inboxId === "string") {
      scopeCond = eq(aiMemoryEntryModel.inboxId, input.inboxId)
    }

    return await tx
      .select(getMetadataColumns())
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          scopeCond,
          input.source
            ? eq(aiMemoryEntryModel.source, input.source)
            : undefined,
          input.status
            ? eq(aiMemoryEntryModel.status, input.status)
            : undefined,
        ),
      )
      .orderBy(
        sql`${aiMemoryEntryModel.confidence} DESC`,
        sql`${aiMemoryEntryModel.hitCount} DESC`,
        sql`${aiMemoryEntryModel.createdAt} DESC`,
      )
      .limit(Math.max(1, Math.min(input.limit ?? 50, 100)))
      .offset(Math.max(0, input.offset ?? 0))
  },

  async countActive(
    input: {
      workspaceId: string
      inboxId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    let scopeCond =
      input.inboxId === null ? isNull(aiMemoryEntryModel.inboxId) : undefined
    if (typeof input.inboxId === "string") {
      scopeCond = eq(aiMemoryEntryModel.inboxId, input.inboxId)
    }
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          scopeCond,
          eq(aiMemoryEntryModel.status, "active"),
        ),
      )
    return Number(row?.count ?? 0)
  },

  async deleteById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const deleted = await tx
      .delete(aiMemoryEntryModel)
      .where(
        and(
          eq(aiMemoryEntryModel.workspaceId, input.workspaceId),
          eq(aiMemoryEntryModel.id, input.id),
        ),
      )
      .returning({ id: aiMemoryEntryModel.id })
    return deleted.length > 0
  },
}
