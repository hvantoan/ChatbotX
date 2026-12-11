import { aiPauseService, conversationService } from "@inboxos.io/business"
import { logger } from "../../../lib/logger"

/**
 * Whether the AI agent may reply on this conversation right now, and why not.
 *
 * Wraps the cached resolver so both AI call sites (the legacy default agent and
 * the Global Router dispatch) read exactly one decision per inbound job. The
 * resolver caches the workspace/channel settings for 5 minutes and reads the
 * conversation row behind its partial index, so this is cheap on the inbound
 * path.
 *
 * Lives here rather than in `ai-pause.ts` so `replies.ts` can re-check the turn
 * between provider retries without importing the drafting module that imports
 * it back (a cycle `pnpm check:circular` rejects).
 */
export function resolveConversationAiPause(conversation: {
  id: string
  workspaceId: string
}) {
  return aiPauseService.resolve({
    workspaceId: conversation.workspaceId,
    conversationId: conversation.id,
  })
}

export type ReplyTurnState =
  | { aborted: false }
  | {
      aborted: true
      /** `bot_off` when the bot switch is off, `paused` otherwise. */
      reason: "bot_off" | "paused"
      /** Why, for logs: `staff_reply`, `timed`, `kill_switch`, … */
      detail: string
    }

/**
 * Whether this turn is still the AI's to answer.
 *
 * Runs between provider retries, when the customer's message may have been
 * waiting 90s: a human who replied (which auto-pauses the AI), a colleague who
 * paused the AI, or a colleague who switched the bot off must all stop the
 * chain before another model call goes out. The conversation row is read
 * uncached on purpose — a cached row can still show `botEnabled: true` right
 * after a pause.
 */
export async function resolveReplyTurnState(input: {
  conversationId: string
  workspaceId: string
}): Promise<ReplyTurnState> {
  const conversation = await conversationService.findByUncached({
    where: { id: input.conversationId, workspaceId: input.workspaceId },
  })
  if (!conversation) {
    return { aborted: true, reason: "paused", detail: "conversation_missing" }
  }
  if (!conversation.botEnabled) {
    return { aborted: true, reason: "bot_off", detail: "bot_disabled" }
  }

  const pause = await resolveConversationAiPause(conversation)
  if (pause.paused) {
    return { aborted: true, reason: "paused", detail: pause.reason ?? "paused" }
  }
  return { aborted: false }
}

/**
 * `resolveReplyTurnState` for the retry loop, which only needs "may the next
 * attempt run?" and a log line when the answer is no.
 */
export async function isReplyTurnStillActive(input: {
  conversationId: string
  workspaceId: string
  logPrefix: string
}): Promise<{ active: true } | { active: false; detail: string }> {
  const state = await resolveReplyTurnState(input)
  if (!state.aborted) {
    return { active: true }
  }
  logger.warn(
    {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      reason: state.reason,
      detail: state.detail,
    },
    `${input.logPrefix} retry skipped: the conversation is no longer the AI's to answer`,
  )
  return { active: false, detail: state.detail }
}
