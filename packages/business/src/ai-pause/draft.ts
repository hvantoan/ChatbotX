import { db, sql } from "@inboxos.io/database/client"
import type {
  AiDraftReason,
  AiDraftSkipReason,
  AiDraftStatus,
} from "@inboxos.io/database/partials"
import { aiDraftRepository } from "@inboxos.io/database/repositories"
import type { AiDraftModel } from "@inboxos.io/database/types"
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
  /** Why a `skipped` draft never went out (required for `skipped`). */
  skipReason?: AiDraftSkipReason | null
  resolvedAt?: Date
  /** Optional owning-conversation guard, used when a send attributes the draft. */
  conversationId?: string
  /** A signed-in member's conversation scope; omitted means workspace-level (token). */
  accessScope?: ConversationMemberScope
}

const DEFAULT_PENDING_LIMIT = 20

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
    return row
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
