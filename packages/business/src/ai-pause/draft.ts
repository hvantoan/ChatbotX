import { db, sql } from "@inboxos.io/database/client"
import type {
  AiDraftReason,
  AiDraftSkipReason,
  AiDraftStatus,
} from "@inboxos.io/database/partials"
import { aiDraftRepository } from "@inboxos.io/database/repositories"
import type { AiDraftModel } from "@inboxos.io/database/types"
import logger from "@inboxos.io/logger"
import { distributedStore } from "@inboxos.io/redis"
import {
  AI_STYLE_LEARN_PRIORITY,
  AIJobAction,
  aiAgentQueue,
} from "@inboxos.io/worker-config"
import { BaseService } from "../base.service"
import {
  allowsConversationMemberScope,
  type ConversationMemberScope,
} from "../conversation/member-scope-policy"
import { conversationService } from "../conversation/service"
import { notFoundException, validationException } from "../errors"

/** The terminal statuses a human may put a pending draft into. */
export type AiDraftResolutionStatus = Exclude<AiDraftStatus, "pending">

export type MarkAiDraftInput = {
  workspaceId: string
  draftId: string
  status: AiDraftResolutionStatus
  /** The message a `used`/`edited` draft became (required for both). */
  sentMessageId?: string | null
  /** Nội dung thực tế đã gửi để học tăng trưởng L2 không phải query lại shard. */
  sentText?: string | null
  /** Why a `skipped` draft never went out (required for `skipped`). */
  skipReason?: AiDraftSkipReason | null
  resolvedAt?: Date
  /** Optional owning-conversation guard, used when a send attributes the draft. */
  conversationId?: string
  /** A signed-in member's conversation scope; omitted means workspace-level (token). */
  accessScope?: ConversationMemberScope
}

const DEFAULT_PENDING_LIMIT = 20
const GENERATE_DRAFT_COOLDOWN_SECONDS = 15

export type RequestGenerateAiDraftResult = {
  queued: boolean
  deduplicated: boolean
  cooldownSeconds: number
}

export type RecordLatestAiDraftResult =
  | { status: "recorded"; draft: AiDraftModel; superseded: number }
  | { status: "already_exists" }
  | { status: "superseded" }

/**
 * The suggestions the AI produced while it was not allowed to answer, and their
 * lifecycle. Drafts are never deleted by a normal flow (phase 2 learns a staff
 * style from them), so a status change is the only way one leaves `pending` —
 * and a terminal draft can never be resurrected or re-marked.
 *
 * Every read and write is workspace-scoped; a draft of another workspace is
 * "not found", never a permission error that would confirm it exists.
 */
class AiDraftService extends BaseService {
  /**
   * The conversation's pending drafts, newest first. The conversation is
   * resolved through the workspace first, so a foreign conversation id is
   * "not found" instead of an empty list that hides nothing but explains
   * nothing either.
   */
  async listPending(input: {
    workspaceId: string
    conversationId: string
    limit?: number
  }): Promise<AiDraftModel[]> {
    await this.requireConversation(input)
    return aiDraftRepository.listPending({
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      limit: input.limit ?? DEFAULT_PENDING_LIMIT,
    })
  }

  /** The conversation's latest pending draft, or `null` when it has none. */
  async findLatestPending(input: {
    workspaceId: string
    conversationId: string
  }): Promise<AiDraftModel | null> {
    const [latest] = await this.listPending({ ...input, limit: 1 })
    return latest ?? null
  }

  /**
   * The draft of one customer turn, whatever its status. The worker reads this
   * before composing: a turn that already has a row must not cost a second
   * model call when the same job is delivered twice, and a terminal row can
   * never be rewritten (so there is nothing to compose either).
   */
  async findByTrigger(input: {
    workspaceId: string
    conversationId: string
    triggerMessageId: string
  }): Promise<AiDraftModel | null> {
    return await aiDraftRepository.findByTriggerMessageId(input)
  }

  /**
   * Stores the draft of the newest completed turn atomically with the supersede
   * transition. The per-conversation advisory lock serializes concurrent
   * generation finishes; inside it, any newer draft row means this older turn
   * lost regardless of which model call finished first, and only strictly older
   * pending turns are skipped. A failed newer composition never reaches this
   * method, so it still never drops the older suggestion.
   */
  async recordLatest(input: {
    workspaceId: string
    conversationId: string
    triggerMessageId: string
    content: string
    reason: AiDraftReason
    aiAgentId?: string | null
    resolvedAt?: Date
  }): Promise<RecordLatestAiDraftResult> {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`ai-draft-turns:${input.workspaceId}:${input.conversationId}`}, 0))`,
      )
      const existing = await aiDraftRepository.findByTriggerMessageId(input, tx)
      if (existing) {
        return { status: "already_exists" }
      }
      if (await aiDraftRepository.hasNewerThan(input, tx)) {
        return { status: "superseded" }
      }
      const superseded = await aiDraftRepository.markPendingSkippedExcept(
        {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          exceptTriggerMessageId: input.triggerMessageId,
          skipReason: "new_customer_message",
          resolvedAt: input.resolvedAt,
        },
        tx,
      )
      const draft = await aiDraftRepository.upsert(input, tx)
      if (!draft) {
        return { status: "already_exists" }
      }
      return { status: "recorded", draft, superseded }
    })
  }

  /** Requires a pending draft of this conversation before a send creates its message. */
  async requirePending(input: {
    workspaceId: string
    conversationId: string
    draftId: string
  }): Promise<AiDraftModel> {
    const draft = await aiDraftRepository.findPendingById({
      workspaceId: input.workspaceId,
      draftId: input.draftId,
    })
    if (!draft || draft.conversationId !== input.conversationId) {
      throw notFoundException("AI draft not found")
    }
    return draft
  }

  /** Cập nhật nội dung nháp đang chờ duyệt dưới advisory lock + optimistic concurrency. */
  async replacePendingContent(input: {
    workspaceId: string
    conversationId: string
    draftId: string
    content: string
    aiAgentId?: string | null
    expectedUpdatedAt?: Date
    accessScope?: ConversationMemberScope
  }): Promise<AiDraftModel> {
    if (input.accessScope && input.accessScope.chatScope !== "all") {
      const [conversation] = await conversationService.findManyByIds({
        workspaceId: input.workspaceId,
        ids: [input.conversationId],
      })
      if (
        !(
          conversation &&
          allowsConversationMemberScope(input.accessScope, conversation)
        )
      ) {
        throw notFoundException("AI draft not found")
      }
    }

    const updated = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`ai-draft-turns:${input.workspaceId}:${input.conversationId}`}, 0))`,
      )
      return await aiDraftRepository.replacePendingContent(
        {
          workspaceId: input.workspaceId,
          draftId: input.draftId,
          content: input.content,
          aiAgentId: input.aiAgentId,
          expectedUpdatedAt: input.expectedUpdatedAt,
        },
        tx,
      )
    })
    if (!updated) {
      throw notFoundException("AI draft not found or already changed")
    }
    return updated
  }

  /** Hàng đợi draft toàn workspace, tôn trọng quyền `accessScope` của member. */
  async listByWorkspace(input: {
    workspaceId: string
    status?: AiDraftStatus
    inboxId?: string
    limit?: number
    offset?: number
    accessScope?: ConversationMemberScope
  }) {
    if (input.accessScope?.chatScope === "none") {
      return []
    }
    const restrictToAssigned = input.accessScope?.chatScope === "assigned"
    return await aiDraftRepository.listByWorkspace({
      workspaceId: input.workspaceId,
      status: input.status,
      inboxId: input.inboxId,
      limit: input.limit,
      offset: input.offset,
      restrictToAssigned,
      assignedUserId: restrictToAssigned
        ? input.accessScope?.userId
        : undefined,
      assignedInboxTeamIds: restrictToAssigned
        ? input.accessScope?.teamIds
        : undefined,
    })
  }

  /** Thống kê tỷ lệ duyệt nguyên văn (`Approval Rate`) cho workspace hoặc một `inboxId`. */
  async getApprovalStats(input: {
    workspaceId: string
    inboxId?: string | null
    rangeDays?: number
  }): Promise<{
    pending: number
    used: number
    edited: number
    skipped: number
    approvalRate: number
  }> {
    const days = Math.max(1, Math.min(input.rangeDays ?? 30, 90))
    const since = new Date(Date.now() - days * 86_400_000)
    const counts = await aiDraftRepository.getApprovalStatsByInbox({
      workspaceId: input.workspaceId,
      inboxId: input.inboxId,
      since,
    })
    const decided = counts.used + counts.edited
    const approvalRate =
      decided > 0 ? Math.round((counts.used / decided) * 1000) / 10 : 0
    return { ...counts, approvalRate }
  }

  /**
   * Moves one pending draft to its terminal status: `used` (sent as-is) or
   * `edited` (sent after a human changed the text) carry the message it became,
   * `skipped` carries why it never went out. Anything already terminal is
   * refused as "not found" — a retried click must not overwrite what a human
   * already sent or dismissed.
   */
  async mark(input: MarkAiDraftInput): Promise<AiDraftModel> {
    const { status } = input
    if (status === "skipped") {
      if (!input.skipReason) {
        throw validationException(
          "skipReason",
          "A skipped AI draft needs the reason it was skipped",
        )
      }
      if (input.sentMessageId) {
        throw validationException(
          "sentMessageId",
          "A skipped AI draft was never sent",
        )
      }
    } else if (!input.sentMessageId) {
      throw validationException(
        "sentMessageId",
        `A ${status} AI draft needs the message it became`,
      )
    }

    if (input.accessScope && input.accessScope.chatScope !== "all") {
      const pending = await aiDraftRepository.findPendingById({
        workspaceId: input.workspaceId,
        draftId: input.draftId,
      })
      const [conversation] = pending
        ? await conversationService.findManyByIds({
            workspaceId: input.workspaceId,
            ids: [pending.conversationId],
          })
        : []
      if (
        !(
          conversation &&
          allowsConversationMemberScope(input.accessScope, conversation)
        )
      ) {
        throw notFoundException("AI draft not found")
      }
    }

    const row = await aiDraftRepository.markStatus({
      workspaceId: input.workspaceId,
      draftId: input.draftId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      status,
      skipReason: status === "skipped" ? (input.skipReason ?? null) : null,
      sentMessageId:
        status === "skipped" ? null : (input.sentMessageId ?? null),
      resolvedAt: input.resolvedAt,
    })
    if (!row) {
      throw notFoundException("AI draft not found")
    }
    const shouldLearnEdited =
      status === "edited" &&
      Boolean(input.sentText?.trim()) &&
      input.sentText?.trim() !== row.content.trim()
    if (status === "used" || shouldLearnEdited) {
      aiAgentQueue
        .add(
          AIJobAction.aiStyleLearnDraft,
          {
            type: AIJobAction.aiStyleLearnDraft,
            data: {
              workspaceId: row.workspaceId,
              draftId: row.id,
              resolution: status,
              sentText: input.sentText ?? undefined,
            },
          },
          {
            priority: AI_STYLE_LEARN_PRIORITY,
            jobId: `ai-style-learn-${row.id}`,
          },
        )
        .catch((err: unknown) => {
          logger.warn(
            { err, workspaceId: row.workspaceId, draftId: row.id },
            "[ai-style] failed to enqueue learn-draft job",
          )
        })
    }
    return row
  }

  /** Đưa job tạo nháp AI vào hàng đợi với cooldown ngắn theo hội thoại để tránh tốn token do bấm lặp. */
  async requestDraftGeneration(input: {
    workspaceId: string
    conversationId: string
    triggerMessageId?: string
    accessScope?: ConversationMemberScope
  }): Promise<RequestGenerateAiDraftResult> {
    const [conversation] = await conversationService.findManyByIds({
      workspaceId: input.workspaceId,
      ids: [input.conversationId],
    })
    if (
      !conversation ||
      (input.accessScope &&
        !allowsConversationMemberScope(input.accessScope, conversation))
    ) {
      throw notFoundException("Conversation not found")
    }

    const cooldownKey = `ai-draft-generate-cooldown:${input.workspaceId}:${input.conversationId}`
    let acquired = true
    try {
      acquired = await distributedStore.setNumberIfNotExists(
        cooldownKey,
        1,
        GENERATE_DRAFT_COOLDOWN_SECONDS,
      )
    } catch (err) {
      logger.warn(
        {
          err,
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
        },
        "[ai-draft] cooldown check failed; falling back to job dedup",
      )
    }

    if (!acquired) {
      return {
        queued: false,
        deduplicated: true,
        cooldownSeconds: GENERATE_DRAFT_COOLDOWN_SECONDS,
      }
    }

    const bucket = Math.floor(
      Date.now() / (GENERATE_DRAFT_COOLDOWN_SECONDS * 1000),
    )
    const jobId = `ai-draft-generate-${input.workspaceId}-${input.conversationId}-${bucket}`

    await aiAgentQueue.add(
      AIJobAction.generateAiDraft,
      {
        type: AIJobAction.generateAiDraft,
        data: {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          ...(input.triggerMessageId
            ? { triggerMessageId: input.triggerMessageId }
            : {}),
        },
      },
      {
        jobId,
        removeOnComplete: { age: 60, count: 100 },
        removeOnFail: { age: 60, count: 100 },
      },
    )

    return {
      queued: true,
      deduplicated: false,
      cooldownSeconds: GENERATE_DRAFT_COOLDOWN_SECONDS,
    }
  }

  private async requireConversation(input: {
    workspaceId: string
    conversationId: string
  }): Promise<void> {
    const [conversation] = await conversationService.findManyByIds({
      workspaceId: input.workspaceId,
      ids: [input.conversationId],
    })
    if (!conversation) {
      throw notFoundException("Conversation not found")
    }
  }
}

export const aiDraftService = new AiDraftService()
