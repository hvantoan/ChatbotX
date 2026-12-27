import {
  and,
  type DatabaseClient,
  db,
  eq,
  gte,
  sql,
} from "@inboxos.io/database/client"
import {
  AI_MEMORY_DEDUP_THRESHOLD,
  AI_MEMORY_MAX_ACTIVE_PER_SCOPE,
  AI_MEMORY_SOURCE_WEIGHTS,
  type AiMemorySource,
  type AiMemoryStatus,
  type AiStyleMetrics,
  type AiStyleProfileStatus,
  type AiStyleRules,
  type AiStyleSourceStats,
  aiStyleMetricsSchema,
  aiStyleRulesSchema,
} from "@inboxos.io/database/partials"
import {
  aiMemoryEntryRepository,
  aiStyleProfileRepository,
  type RankedAiMemoryEntry,
} from "@inboxos.io/database/repositories"
import {
  contactInboxModel,
  conversationModel,
  inboxModel,
} from "@inboxos.io/database/schema"
import type {
  AiMemoryEntryModel,
  AiStyleProfileModel,
} from "@inboxos.io/database/types"
import { withCache } from "@inboxos.io/redis"
import { BaseService } from "../base.service"
import { notFoundException, validationException } from "../errors"
import { aiStyleProfileCacheTag } from "./cache-tag"
import { hasPromptInjectionSignal, maskVietnamesePII } from "./pii-masker"

export type UpsertMemoryIncrementalInput = {
  workspaceId: string
  inboxId: string | null
  source: AiMemorySource
  sourceRefId?: string | null
  tag?: string | null
  customerText: string
  replyBubbles: string[]
  embedding: number[]
  embeddingProvider: string
  embeddingModelId: string
  dedupThreshold?: number
  tx?: DatabaseClient
}

export type UpsertMemoryIncrementalResult =
  | { action: "inserted"; entry: AiMemoryEntryModel }
  | { action: "overridden"; entry: AiMemoryEntryModel }
  | { action: "reinforced"; id: string }
  | { action: "skipped_duplicate" }
  | { action: "rejected_unsafe" }

const PROFILE_CACHE_TTL_SECONDS = 300

/**
 * Dịch vụ nghiệp vụ thuần dữ liệu cho hệ thống học phong cách tăng trưởng L1/L2.
 * KHÔNG import `@inboxos.io/ai` (nhận vector/rules thuần để tránh circular dependency).
 */
class AiStyleService extends BaseService {
  /** Xác minh `inboxId` thuộc đúng `workspaceId` trước mọi thao tác. */
  async assertInboxBelongsToWorkspace(input: {
    workspaceId: string
    inboxId: string | null
    tx?: DatabaseClient
  }): Promise<void> {
    if (!input.inboxId) {
      return
    }
    const tx = input.tx ?? db
    const [row] = await tx
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.id, input.inboxId),
          eq(inboxModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    if (!row) {
      throw notFoundException("Inbox not found")
    }
  }

  /** Đọc profile active của `inboxId` (fallback về global `inboxId IS NULL`), có negative-cache tránh bỏ qua `null`. */
  async getActiveProfile(input: {
    workspaceId: string
    inboxId: string | null
  }): Promise<AiStyleProfileModel | null> {
    const cacheKey = `ai-style-active:${input.workspaceId}:${input.inboxId ?? "global"}`
    const cached = await withCache<{ profile: AiStyleProfileModel | null }>(
      cacheKey,
      async () => {
        const profile =
          await aiStyleProfileRepository.findActiveWithGlobalFallback({
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
          })
        return { profile }
      },
      {
        ttl: PROFILE_CACHE_TTL_SECONDS,
        tags: [aiStyleProfileCacheTag(input.workspaceId)],
      },
    )
    return cached.profile
  }

  async listProfiles(input: {
    workspaceId: string
    inboxId?: string | null
    includeAllScopes?: boolean
    limit?: number
  }): Promise<AiStyleProfileModel[]> {
    if (input.inboxId) {
      await this.assertInboxBelongsToWorkspace({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
    }
    return await aiStyleProfileRepository.list(input)
  }

  async createProfileVersion(input: {
    workspaceId: string
    inboxId: string | null
    status: AiStyleProfileStatus
    metrics: AiStyleMetrics
    rules: AiStyleRules
    sourceStats: AiStyleSourceStats
    scanRunId?: string | null
    createdById?: string | null
    tx?: DatabaseClient
  }): Promise<AiStyleProfileModel> {
    await this.assertInboxBelongsToWorkspace({
      workspaceId: input.workspaceId,
      inboxId: input.inboxId,
      tx: input.tx,
    })
    const metrics = aiStyleMetricsSchema.parse(input.metrics)
    const rules = aiStyleRulesSchema.parse(input.rules)
    const execute = async (tx: DatabaseClient) =>
      aiStyleProfileRepository.createNextVersion(
        {
          ...input,
          metrics,
          rules,
        },
        tx,
      )
    const created = input.tx
      ? await execute(input.tx)
      : await db.transaction(execute)
    if (input.status === "active") {
      await this.invalidateCacheTags([
        aiStyleProfileCacheTag(input.workspaceId),
      ])
    }
    return created
  }

  async updateRulesAsNewVersion(input: {
    workspaceId: string
    profileId: string
    rules: AiStyleRules
    activate?: boolean
    createdById?: string | null
  }): Promise<AiStyleProfileModel> {
    const existing = await aiStyleProfileRepository.findById({
      workspaceId: input.workspaceId,
      id: input.profileId,
    })
    if (!existing) {
      throw notFoundException("AI style profile not found")
    }
    const rules = aiStyleRulesSchema.parse(input.rules)
    const created = await db.transaction(async (tx) =>
      aiStyleProfileRepository.createNextVersion(
        {
          workspaceId: input.workspaceId,
          inboxId: existing.inboxId,
          status: input.activate === false ? "draft" : "active",
          metrics: existing.metrics,
          rules,
          sourceStats: existing.sourceStats,
          createdById: input.createdById ?? null,
        },
        tx,
      ),
    )
    if (created.status === "active") {
      await this.invalidateCacheTags([
        aiStyleProfileCacheTag(input.workspaceId),
      ])
    }
    return created
  }

  async activateProfile(input: {
    workspaceId: string
    profileId: string
  }): Promise<AiStyleProfileModel> {
    const activated = await db.transaction(async (tx) =>
      aiStyleProfileRepository.activateVersion(
        { workspaceId: input.workspaceId, id: input.profileId },
        tx,
      ),
    )
    if (!activated) {
      throw notFoundException("AI style profile not found")
    }
    await this.invalidateCacheTags([aiStyleProfileCacheTag(input.workspaceId)])
    return activated
  }

  /**
   * Ghi tăng trưởng một mẫu vào `AIMemoryEntry`:
   * - Mask PII & chặn prompt injection trước khi lưu.
   * - Dùng `pg_advisory_xact_lock` chống race dedup khi 2 job chạy song song.
   * - Chỉ dedup trong cùng `(workspaceId, inboxId, embeddingProvider, embeddingModelId)`.
   * - Giới hạn cứng `AI_MEMORY_MAX_ACTIVE_PER_SCOPE` để bảo vệ RAM của HNSW index.
   */
  async upsertMemoryIncremental(
    input: UpsertMemoryIncrementalInput,
  ): Promise<UpsertMemoryIncrementalResult> {
    await this.assertInboxBelongsToWorkspace({
      workspaceId: input.workspaceId,
      inboxId: input.inboxId,
      tx: input.tx,
    })

    const maskedCustomer = maskVietnamesePII(input.customerText.trim())
    const maskedBubbles = input.replyBubbles
      .map((bubble) => maskVietnamesePII(bubble.trim()).maskedText)
      .filter(Boolean)

    if (
      maskedCustomer.maskedText.length < 3 ||
      maskedBubbles.length === 0 ||
      hasPromptInjectionSignal(maskedCustomer.maskedText) ||
      maskedBubbles.some((b) => hasPromptInjectionSignal(b))
    ) {
      return { action: "rejected_unsafe" }
    }

    const weight = AI_MEMORY_SOURCE_WEIGHTS[input.source]
    const threshold = input.dedupThreshold ?? AI_MEMORY_DEDUP_THRESHOLD

    const execute = async (
      tx: DatabaseClient,
    ): Promise<UpsertMemoryIncrementalResult> => {
      const lockKey = `ai-memory-dedup:${input.workspaceId}:${input.inboxId ?? "global"}`
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      )

      if (input.sourceRefId) {
        const existingRef = await aiMemoryEntryRepository.findBySourceRef(
          {
            workspaceId: input.workspaceId,
            source: input.source,
            sourceRefId: input.sourceRefId,
          },
          tx,
        )
        if (existingRef) {
          return { action: "skipped_duplicate" }
        }
      }

      const nearest = await aiMemoryEntryRepository.findNearestForDedup(
        {
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          embedding: input.embedding,
          embeddingProvider: input.embeddingProvider,
          embeddingModelId: input.embeddingModelId,
        },
        tx,
      )

      if (nearest && nearest.similarity >= threshold) {
        if (weight > nearest.confidence) {
          const overridden = await aiMemoryEntryRepository.overrideExisting(
            {
              workspaceId: input.workspaceId,
              id: nearest.id,
              source: input.source,
              sourceRefId: input.sourceRefId ?? null,
              tag: input.tag ?? nearest.tag,
              replyBubbles: maskedBubbles,
              confidence: weight,
            },
            tx,
          )
          if (overridden) {
            return { action: "overridden", entry: overridden }
          }
        }
        await aiMemoryEntryRepository.incrementHit(
          {
            workspaceId: input.workspaceId,
            id: nearest.id,
            confidenceBoost: input.source === "used_draft" ? 0.03 : 0,
          },
          tx,
        )
        return { action: "reinforced", id: nearest.id }
      }

      const inserted = await aiMemoryEntryRepository.insert(
        {
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          source: input.source,
          status: "active",
          sourceRefId: input.sourceRefId ?? null,
          tag: input.tag ?? null,
          customerText: maskedCustomer.maskedText,
          replyBubbles: maskedBubbles,
          embedding: input.embedding,
          embeddingProvider: input.embeddingProvider,
          embeddingModelId: input.embeddingModelId,
          confidence: weight,
          hitCount: 0,
        },
        tx,
      )
      if (!inserted) {
        return { action: "skipped_duplicate" }
      }

      await aiMemoryEntryRepository.evictOverflow(
        {
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          maxActive: AI_MEMORY_MAX_ACTIVE_PER_SCOPE,
        },
        tx,
      )
      return { action: "inserted", entry: inserted }
    }

    if (input.tx) {
      return await execute(input.tx)
    }
    return await db.transaction(execute)
  }

  /**
   * Truy xuất top mẫu bộ nhớ L2: chỉ đọc `inboxId` hiện tại và `inboxId IS NULL`,
   * khớp chặt `(embeddingProvider, embeddingModelId)`.
   */
  async retrieveMemories(input: {
    workspaceId: string
    inboxId: string | null
    embedding: number[]
    embeddingProvider: string
    embeddingModelId: string
    minSimilarity: number
    limit?: number
  }): Promise<RankedAiMemoryEntry[]> {
    return await aiMemoryEntryRepository.retrieveRanked(input)
  }

  async listMemories(input: {
    workspaceId: string
    inboxId?: string | null
    source?: AiMemorySource
    status?: AiMemoryStatus
    limit?: number
    offset?: number
  }): Promise<Omit<AiMemoryEntryModel, "embedding">[]> {
    if (input.inboxId) {
      await this.assertInboxBelongsToWorkspace({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
    }
    return await aiMemoryEntryRepository.list(input)
  }

  async countActiveMemories(input: {
    workspaceId: string
    inboxId?: string | null
  }): Promise<number> {
    if (input.inboxId) {
      await this.assertInboxBelongsToWorkspace({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
    }
    return await aiMemoryEntryRepository.countActive(input)
  }

  async deleteMemory(input: {
    workspaceId: string
    id: string
  }): Promise<void> {
    const deleted = await aiMemoryEntryRepository.deleteById(input)
    if (!deleted) {
      throw notFoundException("AI memory entry not found")
    }
  }

  /** Lấy danh sách hội thoại gần đây của đúng `inboxId` từ primary DB trước khi đọc shard `Message`. */
  async listCandidateConversationsForScan(input: {
    workspaceId: string
    inboxId: string
    since: Date
    limit?: number
  }): Promise<Array<{ conversationId: string; contactInboxId: string }>> {
    await this.assertInboxBelongsToWorkspace({
      workspaceId: input.workspaceId,
      inboxId: input.inboxId,
    })
    const maxConversations = Math.max(1, Math.min(input.limit ?? 80, 200))
    const canonicalContactInbox = db
      .selectDistinctOn([contactInboxModel.contactId], {
        id: contactInboxModel.id,
        contactId: contactInboxModel.contactId,
        inboxId: contactInboxModel.inboxId,
      })
      .from(contactInboxModel)
      .orderBy(
        contactInboxModel.contactId,
        sql`${contactInboxModel.lastMessageAt} DESC NULLS LAST`,
        sql`${contactInboxModel.id} DESC`,
      )
      .as("canonical_ci")

    return await db
      .select({
        conversationId: conversationModel.id,
        contactInboxId: canonicalContactInbox.id,
      })
      .from(conversationModel)
      .innerJoin(
        canonicalContactInbox,
        eq(canonicalContactInbox.contactId, conversationModel.contactId),
      )
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(canonicalContactInbox.inboxId, input.inboxId),
          gte(conversationModel.lastActivityAt, input.since),
        ),
      )
      .orderBy(sql`${conversationModel.lastActivityAt} DESC NULLS LAST`)
      .limit(maxConversations)
  }

  /** Lấy `inboxId` mới nhất của một conversation theo `lastMessageAt DESC, id DESC`. */
  async resolveConversationInboxId(input: {
    workspaceId: string
    conversationId: string
  }): Promise<string | null> {
    const [row] = await db
      .select({ inboxId: contactInboxModel.inboxId })
      .from(conversationModel)
      .innerJoin(
        contactInboxModel,
        eq(contactInboxModel.contactId, conversationModel.contactId),
      )
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(conversationModel.id, input.conversationId),
        ),
      )
      .orderBy(
        sql`${contactInboxModel.lastMessageAt} DESC NULLS LAST`,
        sql`${contactInboxModel.id} DESC`,
      )
      .limit(1)
    return row?.inboxId ?? null
  }

  validateScanRangeDays(rangeDays: number): number {
    if (!Number.isInteger(rangeDays) || rangeDays < 1 || rangeDays > 90) {
      throw validationException(
        "rangeDays",
        "rangeDays must be between 1 and 90",
      )
    }
    return rangeDays
  }
}

export const aiStyleService = new AiStyleService()
