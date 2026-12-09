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
  /** A signed-in member's conversation scope; omitted means workspace-level (token). */
  accessScope?: ConversationMemberScope
}

const DEFAULT_PENDING_LIMIT = 20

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
   * Stores a composed suggestion, keyed by the customer turn it answers: a
   * retried worker updates the same row instead of stacking a duplicate.
   * `null` when that turn already reached a terminal status.
   */
  async record(input: {
    workspaceId: string
    conversationId: string
    triggerMessageId: string
    content: string
    reason: AiDraftReason
    aiAgentId?: string | null
  }): Promise<AiDraftModel | null> {
    return await aiDraftRepository.upsert(input)
  }

  /**
   * A newer customer message supersedes the drafts of the turns before it: only
   * the latest turn is answered, so the older suggestions can never be sent.
   * The draft of `exceptTriggerMessageId` is kept `pending`.
   */
  async skipSuperseded(input: {
    workspaceId: string
    conversationId: string
    exceptTriggerMessageId: string
    resolvedAt?: Date
  }): Promise<number> {
    return await aiDraftRepository.markPendingSkippedExcept({
      ...input,
      skipReason: "new_customer_message",
    })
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
