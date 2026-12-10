import { AI_PROVIDER_CHAIN_MAX_ATTEMPTS } from "@inboxos.io/ai"
import { logger } from "../../../lib/logger"

/** `sendMessage` system tool already delivered text straight to the customer. */
export type DirectSendTracker = { sent: boolean; sentText: string }

/**
 * Side effects a reply chain has already caused, shared by every provider
 * attempt of one turn.
 *
 * A fallback chain may only move on to the next provider while nothing has
 * reached the customer and no irreversible tool has run. Once one of these is
 * set the chain stops: retrying on a second provider would either send a second
 * answer on top of a partial one, or repeat a handoff / flow send.
 */
export type ReplyChainSideEffects = {
  directSendTracker: DirectSendTracker
  /** `connect_user_to_human` system tool already handed the conversation off. */
  handoffToolTracker: { executed: boolean }
  /** `triggerFlow` system tool already enqueued a flow for this contact. */
  triggerFlowCalled: boolean
  /** Streaming text parts already handed to the channel before an error. */
  sentPartCount: number
  /** AI agent action rules already executed (tags, fields, flows, assignment). */
  executedRuleIds: Set<string>
  /** Rich mode already enqueued customer messages. */
  richMessagesSent: number
  /** Rich mode already executed actions. */
  richActionsExecuted: number
}

export const createReplyChainSideEffects = (): ReplyChainSideEffects => ({
  directSendTracker: { sent: false, sentText: "" },
  handoffToolTracker: { executed: false },
  triggerFlowCalled: false,
  sentPartCount: 0,
  executedRuleIds: new Set<string>(),
  richMessagesSent: 0,
  richActionsExecuted: 0,
})

/**
 * Whether this chain already changed customer-visible state, i.e. whether
 * failing over to another provider is unsafe.
 */
export function hasCommittedReplySideEffects(
  chain: ReplyChainSideEffects,
): boolean {
  return (
    chain.directSendTracker.sent ||
    chain.handoffToolTracker.executed ||
    chain.triggerFlowCalled ||
    chain.sentPartCount > 0 ||
    chain.executedRuleIds.size > 0 ||
    chain.richMessagesSent > 0 ||
    chain.richActionsExecuted > 0
  )
}

/**
 * Trims a provider list to `AI_PROVIDER_CHAIN_MAX_ATTEMPTS`.
 *
 * The cap is what makes `aiProviderChainTimeoutMs` a true bound on one reply
 * chain: the Global Router takes its distributed lock before an agent's
 * provider list is resolved, so the lease can only be sized from this ceiling.
 * A list longer than the cap is logged rather than silently ignored.
 */
export function capProviderAttempts<T>(
  providers: T[],
  context: { conversationId: string; logPrefix: string; workspaceId: string },
): T[] {
  if (providers.length <= AI_PROVIDER_CHAIN_MAX_ATTEMPTS) {
    return providers
  }

  logger.warn(
    {
      conversationId: context.conversationId,
      workspaceId: context.workspaceId,
      providerCount: providers.length,
      maxAttempts: AI_PROVIDER_CHAIN_MAX_ATTEMPTS,
    },
    `${context.logPrefix} provider list truncated to the fallback chain cap`,
  )

  return providers.slice(0, AI_PROVIDER_CHAIN_MAX_ATTEMPTS)
}
