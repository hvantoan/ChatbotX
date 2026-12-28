import { buildRuntimeStyleContext } from "@inboxos.io/ai/style-learning"
import {
  type AiPauseState,
  aiAgentService,
  aiDefaultsService,
  aiDraftService,
} from "@inboxos.io/business"
import {
  type AIAgentModelConfig,
  type AiDraftReason,
  aiAgentProviderModels,
} from "@inboxos.io/database/partials"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import type { ModelMessage } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { isBotMessageQuotaReached } from "../../../lib/is-bot-message-quota-reached"
import { logger } from "../../../lib/logger"
import type { BeforeProviderRetryDecision } from "../shared/provider-retry"
import { generateAIReplyText } from "./replies"
import { containsBotSelfDisclosure } from "./sales-guard"
import { resolveReplyTurnState } from "./turn-state"

// Re-exported for the inbound path, which gates both AI call sites on one
// decision. The implementation moved to `turn-state.ts` so `replies.ts` can
// re-check the turn between retries without a circular import.
export { resolveConversationAiPause } from "./turn-state"

/**
 * Why a paused turn produced no suggestion. Logged, never stored: the draft row
 * only ever carries `ai_paused` or `bot_off` as its `reason`.
 */
export type PausedDraftSkipCode =
  | "already_drafted"
  | "empty_completion"
  | "kill_switch"
  | "no_agent"
  | "not_a_customer_turn"
  | "quota_reached"
  | "superseded"
  | "failed"

export type PausedDraftOutcome =
  | { status: "drafted"; draftId: string; superseded: number }
  | { status: "skipped"; code: PausedDraftSkipCode }

/**
 * Whether a suggestion may still be worth composing after a provider backoff.
 *
 * Composing a draft is expected to happen while the AI is paused or the bot is
 * off, so the pause itself is never a reason to stop. What ends the retry is a
 * changed situation: another job already stored this turn's suggestion, or the
 * AI is available again, which means the live reply path owns the turn now.
 */
async function resolveDraftRetryDecision(input: {
  conversationId: string
  triggerMessageId: string
  workspaceId: string
  isManualDraft?: boolean
}): Promise<BeforeProviderRetryDecision> {
  const [turnState, existing] = await Promise.all([
    resolveReplyTurnState(input),
    aiDraftService.findByTrigger({
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      triggerMessageId: input.triggerMessageId,
    }),
  ])
  if (existing) {
    return { abort: "paused", detail: "already_drafted" }
  }
  if (!(input.isManualDraft || turnState.aborted)) {
    return { abort: "paused", detail: "ai_resumed" }
  }
  return { continue: true }
}

/**
 * The AI produced a suggestion instead of a reply: compose one for the customer
 * turn being answered, store it, and never send it.
 *
 * Mirrors the reply path where it matters — same default agent resolution, same
 * workspace model inheritance, same conversation history/summary (the caller
 * passes the builder the reply path uses) and the agent's own prompt — but runs
 * with tools disabled ({@link generateAIReplyText}), so a suggestion can never
 * call `sendMessage`, a flow, a handoff or an MCP tool on its own.
 *
 * Bounded and fail-soft by contract: this runs inside a job that also delivers
 * flows, keyword replies and trigger side effects, so a drafting failure is
 * logged and swallowed rather than retried at the cost of those.
 */
export async function composePausedDraft(input: {
  /** `bot_off` when the conversation's bot switch is off, `ai_paused` otherwise. */
  reason: AiDraftReason
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  triggerMessageId: string
  /** `kill_switch` and every other reason that forbids drafting at all. */
  pausedReason: AiPauseState["reason"]
  /**
   * Builds the model messages for this turn exactly as the reply path would,
   * from the agent's resolved model list (the AI context is model-bound).
   */
  buildMessages: (
    models: AIAgentModelConfig[],
  ) => Promise<{ messages: ModelMessage[]; summary?: string }>
  /** True for a turn a suggestion may answer at all (customer message with content). */
  draftable: boolean
  /** Khi tạo nháp thủ công thì vẫn retry ngay cả khi AI không ở trạng thái tạm dừng. */
  isManualDraft?: boolean
}): Promise<PausedDraftOutcome> {
  const { conversation, reason, triggerMessageId } = input
  const workspaceId = conversation.workspaceId
  const conversationId = conversation.id

  if (!input.draftable) {
    return { status: "skipped", code: "not_a_customer_turn" }
  }
  // The workspace kill switch stops the AI entirely — a suggestion would be a
  // model call the switch is there to prevent.
  if (input.pausedReason === "kill_switch") {
    return { status: "skipped", code: "kill_switch" }
  }

  try {
    const aiAgent = await aiAgentService.findDefault(workspaceId)
    if (!aiAgent) {
      return { status: "skipped", code: "no_agent" }
    }
    // Same gate the bot-send queue applies: a workspace that cannot send a bot
    // message must not spend a model call composing one.
    if (await isBotMessageQuotaReached(workspaceId)) {
      return { status: "skipped", code: "quota_reached" }
    }

    // A redelivered job (or a coalesced one) answers a turn that already has a
    // row: composing again would be a second model call for the same turn, and
    // a terminal row can never be rewritten anyway.
    const existing = await aiDraftService.findByTrigger({
      workspaceId,
      conversationId,
      triggerMessageId,
    })
    if (existing) {
      return { status: "skipped", code: "already_drafted" }
    }

    const models = await aiDefaultsService.resolveModels({
      workspaceId,
      kind: "llm",
      override: aiAgentProviderModels.parse(aiAgent.models),
    })
    const context = await input.buildMessages(models)
    const lastCustomerMessage = [...context.messages]
      .reverse()
      .find((m) => m.role === "user")
    const lastCustomerText =
      typeof lastCustomerMessage?.content === "string"
        ? lastCustomerMessage.content
        : ""
    const styleContext = await buildRuntimeStyleContext({
      workspaceId,
      inboxId: input.contactInbox.inboxId,
      lastCustomerText,
    })
    const untrustedReferenceMessages: ModelMessage[] =
      styleContext.untrustedReferenceJson
        ? [{ role: "user", content: styleContext.untrustedReferenceJson }]
        : []

    const generated = await generateAIReplyText({
      conversation,
      contactInbox: input.contactInbox,
      messages: context.messages,
      summary: context.summary,
      aiAgent,
      providers: models,
      extraSystemPrompt: styleContext.extraSystemPrompt || undefined,
      untrustedReferenceMessages,
      beforeProviderRetry: async () =>
        await resolveDraftRetryDecision({
          conversationId,
          triggerMessageId,
          workspaceId,
          isManualDraft: input.isManualDraft,
        }),
    })
    if (!generated) {
      logger.info(
        { conversationId, workspaceId, triggerMessageId, reason },
        "[ai-pause] no suggestion composed: every provider returned no text",
      )
      return { status: "skipped", code: "empty_completion" }
    }
    if (containsBotSelfDisclosure(generated.text)) {
      logger.warn(
        { conversationId, workspaceId, triggerMessageId, reason },
        "[ai-pause] draft flagged for bot self-disclosure",
      )
    }

    // Only the latest customer turn keeps a pending suggestion. The check,
    // the supersede transition and this turn's upsert commit in one locked
    // transaction, so completion order cannot let an older job retire a newer
    // draft; a failed composition still never drops the older one.
    const stored = await aiDraftService.recordLatest({
      workspaceId,
      conversationId,
      triggerMessageId,
      content: generated.text,
      reason,
      aiAgentId: aiAgent.id,
    })
    if (stored.status === "already_exists") {
      return { status: "skipped", code: "already_drafted" }
    }
    if (stored.status === "superseded") {
      return { status: "skipped", code: "superseded" }
    }
    const { draft, superseded } = stored

    logger.info(
      {
        conversationId,
        workspaceId,
        triggerMessageId,
        draftId: draft.id,
        aiAgentId: aiAgent.id,
        provider: generated.provider,
        modelId: generated.modelId,
        reason,
        superseded,
      },
      "[ai-pause] suggestion stored instead of an AI reply",
    )
    return { status: "drafted", draftId: draft.id, superseded }
  } catch (err) {
    logger.error(
      {
        err: normalizeError(err),
        conversationId,
        workspaceId,
        triggerMessageId,
        reason,
      },
      "[ai-pause] composing the paused reply suggestion failed",
    )
    return { status: "skipped", code: "failed" }
  }
}
