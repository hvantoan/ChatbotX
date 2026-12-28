import { messageService, queueMessageCreatedEvent } from "@inboxos.io/business"
import {
  aiAgentSalesProfileSchema,
  type DefaultReplyFrequency,
} from "@inboxos.io/database/partials"
import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
  MessageModel,
} from "@inboxos.io/database/types"
import { emit } from "@inboxos.io/event-bus"
import { createId } from "@inboxos.io/utils"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../../lib/logger"
import { handoffExecutorService } from "../../../trigger/services/handoff-executor.service"
import { sendMessageAndWait } from "../../utils/message"
import { triggerDefaultReplyFlow } from "./default-reply"
import { resolveSalesHandoffMessage } from "./sales-guard"
import { resolveReplyTurnState } from "./turn-state"

/**
 * CB-78 — what happens after CB-77's provider chain gives up.
 *
 * One inbound customer turn can exhaust every configured provider and every
 * retry with nothing committed to the channel. The customer is then owed a
 * reply and the team is owed the conversation, but only once: both workers
 * (`automated-response/index.ts`) and the Global Router dispatch share this
 * module so the ordering and the one-shot guards can never diverge.
 *
 * Order (PO decision D1): the workspace's Default Reply flow is always tried
 * first, and only a `skipped`/`throttled` result (no flow ran) escalates to the
 * human handoff + customer fallback message + internal `ai_error` notice.
 */

/** Discriminator written into `contentAttributes` of the internal notice. */
export const AI_FALLBACK_ACTIVITY_TYPE = "aiFallbackActivity"

/**
 * Why the AI handed over. A code (not free text) is stored so a later ticket
 * (CB-86) can extend the reasons without rewriting existing rows.
 */
export const aiFallbackReasonCodes = [
  "ai_error",
  "no_ai_agent",
  "unsupported_message",
  "stopped_mid_retry",
] as const
export type AiFallbackReasonCode = (typeof aiFallbackReasonCodes)[number]

/** Handoff reason recorded in the conversation transfer analytics. */
export const AI_EXHAUSTED_HANDOFF_REASON = "ai_all_retries_failed"

/**
 * P0 copy is hardcoded: an admin-facing setting for the waiting message is
 * deferred to P1, so every workspace gets a sentence that is safe to send.
 * Neither string may name the bot, the AI, or a system error.
 */
const AI_FALLBACK_CUSTOMER_MESSAGES = {
  en: "Thanks for your message — our team will get back to you shortly.",
  vi: "Dạ, bên mình đã nhận được tin nhắn và sẽ phản hồi anh/chị ngay ạ.",
} as const

/** The internal timeline notice; only ever rendered in the Inbox. */
const AI_FALLBACK_ACTIVITY_TEXTS = {
  ai_error: {
    en: "AI hit an error, so this conversation was handed to your team",
    vi: "AI gặp lỗi nên đã chuyển hội thoại cho nhân viên",
  },
  no_ai_agent: {
    en: "No default AI agent is configured for this workspace",
    vi: "Chưa có trợ lý AI mặc định được cấu hình cho workspace này",
  },
  unsupported_message: {
    en: "This message type is not supported by AI yet",
    vi: "AI chưa hỗ trợ xử lý loại tin nhắn này",
  },
  stopped_mid_retry: {
    en: "AI stopped mid-retry because this conversation changed hands",
    vi: "AI đã dừng giữa chừng do hội thoại đã được tiếp nhận hoặc thay đổi trạng thái",
  },
} as const satisfies Record<AiFallbackReasonCode, Record<"en" | "vi", string>>

type AiFallbackLocale = keyof typeof AI_FALLBACK_CUSTOMER_MESSAGES

/**
 * Workspace language decides the copy. Anything that is not English falls back
 * to Vietnamese, matching the platform default rather than guessing.
 */
export function resolveAiFallbackLocale(
  language: string | null | undefined,
): AiFallbackLocale {
  const normalized = (language ?? "").trim().toLowerCase()
  return normalized.startsWith("en") ? "en" : "vi"
}

/**
 * The one message the customer sees. A sales-profile agent answers in its own
 * voice (`handoffMessage`, sanitized of bot self-disclosure) so the turn that
 * failed still reads as the same persona.
 */
export function resolveAiFallbackCustomerMessage(input: {
  language: string | null | undefined
  salesProfile?: AIAgentModel["salesProfile"] | null
}): string {
  const parsed = input.salesProfile
    ? aiAgentSalesProfileSchema.safeParse(input.salesProfile)
    : null
  if (parsed?.success && parsed.data.enabled) {
    return resolveSalesHandoffMessage(parsed.data)
  }
  return AI_FALLBACK_CUSTOMER_MESSAGES[resolveAiFallbackLocale(input.language)]
}

export function resolveAiFallbackActivityText(
  language: string | null | undefined,
  reasonCode: AiFallbackReasonCode = "ai_error",
): string {
  return AI_FALLBACK_ACTIVITY_TEXTS[reasonCode][
    resolveAiFallbackLocale(language)
  ]
}

/**
 * How a fully exhausted turn was resolved:
 * - `defaultReplyTriggered` — the workspace flow owns the reply (nothing else).
 * - `fallbackSent` — handoff won the race, so the customer message and the
 *   internal notice were written.
 * - `stillOwnedByAI` — a human took over (or the bot was switched off) after
 *   the last attempt; nothing may answer this turn any more.
 * - `alreadyHandedOff` — another worker/POST already handed the conversation
 *   over; the fallback message was deliberately not sent twice.
 */
export type AiFallbackHandoffStatus =
  | "alreadyHandedOff"
  | "defaultReplyTriggered"
  | "fallbackSent"
  | "stillOwnedByAI"

export type AiFallbackHandoffInput = {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  contactId: string
  workspaceId: string
  /** `Workspace.language`; drives both the customer message and the notice. */
  language?: string | null
  defaultReplyFlowId: string | null | undefined
  defaultReplyFrequency: DefaultReplyFrequency
  /** The agent whose profile decides the copy (`null` = no agent). */
  salesProfile?: AIAgentModel["salesProfile"] | null
  triggerMessageId?: string
  triggerMessageCreatedAt?: Date
  /** Start of the AI turn, for the single `message:bot_received` latency. */
  startTime: number
  /** Analytics origin; the Global Router keeps its own trigger type. */
  triggerType?: string
}

/**
 * Resolves one exhausted AI turn exactly once.
 *
 * The handoff is executed *before* the customer message because
 * `handOffIfBotEnabled` is the atomic idempotency guard: only the worker that
 * flips `botEnabled` may send the fallback, so a duplicate job cannot produce a
 * second message or a second internal notice.
 */
export async function handleExhaustedAiTurn(
  input: AiFallbackHandoffInput,
): Promise<AiFallbackHandoffStatus> {
  const {
    conversation,
    contactInbox,
    contactId,
    workspaceId,
    language,
    defaultReplyFlowId,
    defaultReplyFrequency,
    salesProfile,
    triggerMessageId,
    triggerMessageCreatedAt,
    startTime,
  } = input

  // The chain stopped before a human took over, but the last retry boundary
  // can be 90s in the past — a reply or a pause in that gap makes this turn
  // someone else's, so it must not receive a bot fallback or a handoff.
  const turnState = await resolveReplyTurnState({
    conversationId: conversation.id,
    workspaceId,
  })
  if (turnState.aborted) {
    logger.info(
      {
        conversationId: conversation.id,
        detail: turnState.detail,
        reason: turnState.reason,
        workspaceId,
      },
      "[automated-response] exhausted turn skipped: the AI no longer owns it",
    )
    return "stillOwnedByAI"
  }

  // D1: Default Reply keeps priority. A configured flow that actually ran owns
  // the reply; the customer then gets a flow, not a canned sentence, and the
  // conversation stays with the bot.
  const defaultReplyResult = await triggerDefaultReplyFlow({
    workspaceId,
    defaultReplyFlowId,
    defaultReplyFrequency,
    conversation,
    contactInbox,
    triggerMessageId,
    triggerMessageCreatedAt,
    trackingContext: triggerMessageId
      ? {
          aiProvider: "none",
          conversationId: conversation.id,
          messageId: triggerMessageId,
          responseType: "flow",
          startTime,
          triggerType: "bot_response_default_reply_flow_ai_failed",
          workspaceId,
        }
      : undefined,
  })
  if (defaultReplyResult === "triggered") {
    return "defaultReplyTriggered"
  }

  const handoff = await handoffExecutorService.execute({
    channel: contactInbox.channel,
    contactId,
    conversationId: conversation.id,
    inboxId: contactInbox.inboxId,
    reason: AI_EXHAUSTED_HANDOFF_REASON,
    reopenUnansweredHumanReplyWindow: true,
    source: "automated_response",
    workspaceId,
  })
  if (handoff.status !== "handedOff") {
    logger.info(
      {
        conversationId: conversation.id,
        workspaceId,
      },
      "[automated-response] exhausted turn already handed off by another worker; skipping the fallback reply",
    )
    return "alreadyHandedOff"
  }

  const customerMessage = resolveAiFallbackCustomerMessage({
    language,
    salesProfile,
  })

  // The customer message is sent in every case; only the analytics attribution
  // needs the triggering message id.
  //
  // The handoff above is already committed, so a retried job would hit the
  // `botEnabled` guard and never send anything. The send is therefore retried
  // here, in-process, and a final failure is logged instead of thrown: the
  // internal notice below must still reach the team so a human picks the
  // conversation up.
  const customerMessageSent = await sendFallbackCustomerMessage({
    conversationId: conversation.id,
    customerMessage,
    trackingContext: triggerMessageId
      ? {
          aiProvider: "none",
          conversationId: conversation.id,
          messageId: triggerMessageId,
          responseType: "ai_agent",
          startTime,
          triggerType: input.triggerType ?? "bot_response_ai_agent_failed",
          workspaceId,
        }
      : undefined,
    workspaceId,
  })

  await recordAiFallbackActivity({
    conversation,
    contactInbox,
    language,
    reasonCode: "ai_error",
    sourceId: `ai-error-handoff:${triggerMessageId ?? conversation.id}`,
  })

  // Exactly one dashboard event per trigger message: the helper is the only
  // place that can emit for this failure mode, and both call sites delegate
  // here instead of emitting their own.
  if (triggerMessageId) {
    await emit("analytics:dashboard", {
      aiProvider: "none",
      channel: contactInbox.channel,
      conversationId: conversation.id,
      eventType: "message:bot_received",
      hasResponse: customerMessageSent,
      inboxId: contactInbox.inboxId,
      messageId: triggerMessageId,
      metadata: {
        fallbackReason: AI_EXHAUSTED_HANDOFF_REASON,
        latency: Date.now() - startTime,
        reasonCode: "ai_error",
        triggerContext: {
          triggerHandler: "fallbackHandoff",
          triggerSource: "worker",
          triggerType: input.triggerType ?? "bot_response_ai_agent_failed",
        },
      },
      occurredAt: new Date(),
      responseType: "ai_agent",
      result: "fallback",
      routeType: "agent",
      workspaceId,
    })
  }

  return "fallbackSent"
}

const FALLBACK_SEND_ATTEMPTS = 3

/**
 * Sends the customer fallback with a few in-process attempts. Never throws:
 * after the handoff a job retry cannot resend, so the caller keeps going and
 * the team still gets the notice. Returns whether the message was enqueued.
 */
async function sendFallbackCustomerMessage(input: {
  conversationId: string
  customerMessage: string
  trackingContext: Parameters<typeof sendMessageAndWait>[2]
  workspaceId: string
}): Promise<boolean> {
  for (let attempt = 1; attempt <= FALLBACK_SEND_ATTEMPTS; attempt++) {
    try {
      await sendMessageAndWait(
        input.conversationId,
        input.customerMessage,
        input.trackingContext,
      )
      return true
    } catch (error) {
      logger.error(
        {
          attempt,
          conversationId: input.conversationId,
          err: normalizeError(error),
          workspaceId: input.workspaceId,
        },
        "[automated-response] unable to send the AI fallback customer message",
      )
    }
  }
  return false
}

/**
 * Writes the one internal `ai_error` notice and publishes it to the Inbox.
 *
 * `sourceId` is deterministic so a redelivered job converges on the same row
 * (`createOrUpdate` dedups by source id) instead of adding a second notice.
 * The row is `senderType: "system"`/`messageType: "activity"`, which no channel
 * sender ever picks up, and the client hides it from the guest Webchat widget.
 */
export async function recordAiFallbackActivity(input: {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  language?: string | null
  reasonCode: AiFallbackReasonCode
  sourceId: string
}): Promise<void> {
  const { conversation, contactInbox } = input

  const { isNew, message } = await messageService.createOrUpdate({
    contactInboxId: contactInbox.id,
    contentAttributes: {
      reasonCode: input.reasonCode,
      type: AI_FALLBACK_ACTIVITY_TYPE,
    },
    contentType: "text",
    conversationId: conversation.id,
    createdAt: new Date(),
    id: createId(),
    messageType: "activity",
    senderId: null,
    senderType: "system",
    sourceId: input.sourceId,
    text: resolveAiFallbackActivityText(input.language, input.reasonCode),
    workspaceId: conversation.workspaceId,
  })

  if (!isNew) {
    return
  }

  try {
    await queueMessageCreatedEvent(
      conversation.workspaceId,
      { ...(message as MessageModel), attachments: [] },
      conversation,
    )
  } catch (error) {
    // The notice is stored; a failed publish only delays it until the next
    // reload and must never turn a resolved turn into a retried job.
    logger.warn(
      {
        conversationId: conversation.id,
        err: normalizeError(error),
        workspaceId: conversation.workspaceId,
      },
      "[automated-response] unable to publish the AI fallback activity",
    )
  }
}
