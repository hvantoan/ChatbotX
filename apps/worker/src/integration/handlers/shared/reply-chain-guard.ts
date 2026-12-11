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
  /** Custom AI functions already wrote contact data. */
  dataWrites: number
  /** MCP tools already ran; they may have caused arbitrary external writes. */
  mcpToolCalls: number
}

export const createReplyChainSideEffects = (): ReplyChainSideEffects => ({
  directSendTracker: { sent: false, sentText: "" },
  handoffToolTracker: { executed: false },
  triggerFlowCalled: false,
  sentPartCount: 0,
  executedRuleIds: new Set<string>(),
  richMessagesSent: 0,
  richActionsExecuted: 0,
  dataWrites: 0,
  mcpToolCalls: 0,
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
    chain.richActionsExecuted > 0 ||
    chain.dataWrites > 0 ||
    chain.mcpToolCalls > 0
  )
}

/**
 * Lazily resolves providers in order and yields no more than
 * `AI_PROVIDER_CHAIN_MAX_ATTEMPTS` eligible attempts.
 *
 * Resolution is lazy so backup integrations are not even loaded while an
 * earlier provider succeeds. Disabled or missing integrations are only
 * skipped rows, not attempts, so
 * they cannot consume the fallback budget. The cap is what makes
 * `aiProviderChainTimeoutMs` a true bound on one reply
 * chain: the Global Router takes its distributed lock before an agent's
 * provider list is resolved, so the lease can only be sized from this ceiling.
 * A list longer than the cap is logged rather than silently ignored.
 */
export async function* capProviderAttempts<T, R>(
  providers: T[],
  context: { conversationId: string; logPrefix: string; workspaceId: string },
  resolveProvider: (provider: T) => Promise<R | null>,
): AsyncGenerator<{ index: number; provider: T; resolution: R }> {
  let eligibleCount = 0
  let inspectedCount = 0

  for (const provider of providers) {
    if (eligibleCount >= AI_PROVIDER_CHAIN_MAX_ATTEMPTS) {
      break
    }
    inspectedCount += 1

    let resolution: R | null
    try {
      resolution = await resolveProvider(provider)
    } catch (error) {
      logger.warn(
        {
          conversationId: context.conversationId,
          workspaceId: context.workspaceId,
          err: error,
        },
        `${context.logPrefix} provider skipped because model resolution failed`,
      )
      continue
    }

    if (resolution === null) {
      continue
    }

    const index = eligibleCount
    eligibleCount += 1
    yield { index, provider, resolution }
  }

  if (
    eligibleCount >= AI_PROVIDER_CHAIN_MAX_ATTEMPTS &&
    inspectedCount < providers.length
  ) {
    logger.warn(
      {
        conversationId: context.conversationId,
        workspaceId: context.workspaceId,
        providerCount: providers.length,
        maxAttempts: AI_PROVIDER_CHAIN_MAX_ATTEMPTS,
      },
      `${context.logPrefix} eligible provider list truncated to the fallback chain cap`,
    )
  }
}

export type StreamFinish = {
  /** The provider stream ended on its own (not an error/interruption). */
  finished: boolean
  /** The provider hit its output-token ceiling, so the text was cut mid-answer. */
  truncated: boolean
}

/**
 * Classifies how a provider stream ended. `truncated` is separate from
 * `finished` on purpose: a length-capped stream ends "successfully" but its
 * text is a prefix of the real answer, which rich mode must never execute.
 */
export async function resolveStreamFinish(
  finishReason: PromiseLike<unknown>,
): Promise<StreamFinish> {
  try {
    const reason = await finishReason
    return {
      finished: reason !== "error" && reason !== "interrupted",
      truncated: reason === "length",
    }
  } catch {
    return { finished: false, truncated: false }
  }
}

export async function didStreamFinish(
  finishReason: PromiseLike<unknown>,
): Promise<boolean> {
  return (await resolveStreamFinish(finishReason)).finished
}
