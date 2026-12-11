import {
  AI_MESSAGE_HISTORY_LOOKBACK_MS,
  MAX_CONVERSATION_HISTORY,
  systemFunctionNames,
} from "@inboxos.io/ai"
import { aiContextService } from "@inboxos.io/ai/server"
import { automatedResponseService } from "@inboxos.io/automated-response"
import {
  aiAgentService,
  aiDefaultsService,
  getContactInputAttachments,
  workspaceService,
} from "@inboxos.io/business"
import { isMessageStorageError } from "@inboxos.io/database/errors"
import {
  type AIAgentModelConfig,
  aiAgentProviderModels,
  aiMessageRoles,
  defaultReplyFrequencies,
} from "@inboxos.io/database/partials"
import {
  createMessageRepository,
  findConversationAIContextState,
  getSafeSinceTime,
} from "@inboxos.io/database/repositories"
import { emit } from "@inboxos.io/event-bus"
import {
  DOCX_MIME_TYPES,
  IMAGE_MIME_TYPES,
  PDF_MIME_TYPES,
} from "@inboxos.io/sdk"
import type { AIJobProcessAutomatedResponse } from "@inboxos.io/worker-config"
import type { ModelMessage } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { sendTypingToChannel } from "../../../chat/handlers/send-message"
import { detectConversationAndContactInbox } from "../../../lib/db"
import { logger } from "../../../lib/logger"
import { TRIGGER_MESSAGE_LOOKBACK_MS } from "../shared/trigger-message"
import { composePausedDraft, resolveConversationAiPause } from "./ai-pause"
import { triggerDefaultReplyFlow } from "./default-reply"
import {
  runGlobalRouter,
  shouldRunGlobalRouterAfterAutomatedResponse,
  shouldStopAutomatedResponseAfterGlobalRouter,
} from "./global-router"
import { replyWithMatchingProducts } from "./product-search"
import { runAgentReply } from "./run-agent-reply"

const SUPPORTED_DOCUMENT_MIME_TYPES = new Set<string>([
  ...PDF_MIME_TYPES,
  ...DOCX_MIME_TYPES,
])
const SUPPORTED_IMAGE_MIME_TYPES = new Set<string>(IMAGE_MIME_TYPES)

function normalizeMimeType(value: string): string {
  return value.toLowerCase().split(";")[0]?.trim() ?? ""
}

function isSupportedDocumentMimeType(mimeType: string): boolean {
  return SUPPORTED_DOCUMENT_MIME_TYPES.has(normalizeMimeType(mimeType))
}

function isSupportedImageMimeType(mimeType: string): boolean {
  return SUPPORTED_IMAGE_MIME_TYPES.has(normalizeMimeType(mimeType))
}

/**
 * Whether this job's turn is one a suggestion may answer at all. Only a
 * customer message produces one (never a staff/bot row, never an echo), and
 * only when it carries something to answer — a payload the worker does not
 * answer keeps whatever behavior it has today.
 */
function isDraftableTurn(
  triggerMessage: { senderType?: string | null; text?: string | null },
  attachmentCount: number,
): boolean {
  return (
    triggerMessage.senderType === "contact" &&
    (Boolean(triggerMessage.text) || attachmentCount > 0)
  )
}

export async function processAutomatedResponse(
  props: AIJobProcessAutomatedResponse["data"],
) {
  const { conversationId, contactInboxId, messageId } = props
  const { conversation, contactInbox } =
    await detectConversationAndContactInbox({
      conversationId,
      contactInboxId,
    })

  const workspace = await workspaceService.findById({
    id: conversation.workspaceId,
  })
  if (!workspaceService.isActiveNow(workspace)) {
    return
  }
  // Smart Delay can leave this job waiting while an agent takes over or an
  // admin disables the bot; the bot switch is re-checked below, once the
  // trigger message is loaded (a switched-off bot still gets a suggestion).
  // Robustness against a stale/unmigrated row: fall back to `allTime`
  // (today's behavior) rather than throwing on an unexpected column value.
  const defaultReplyFrequency =
    defaultReplyFrequencies.safeParse(workspace.defaultReplyFrequency).data ??
    defaultReplyFrequencies.enum.allTime

  const repo = await createMessageRepository()
  const triggerMessage = await repo.findTriggerMessage({
    id: messageId,
    conversationId: conversation.id,
    workspaceId: conversation.workspaceId,
    sinceTime:
      getSafeSinceTime(
        contactInbox.lastMessageAt ?? contactInbox.createdAt,
        TRIGGER_MESSAGE_LOOKBACK_MS,
      ) ?? new Date(0),
    requireCompleteResults: true,
  })
  if (!triggerMessage) {
    logger.warn(
      {
        contactInboxId: contactInbox.id,
        conversationId: conversation.id,
        messageId,
        workspaceId: conversation.workspaceId,
      },
      "Automated response trigger message was not found",
    )
  }
  const triggerAttachments = triggerMessage
    ? getContactInputAttachments(triggerMessage)
    : []
  const isFileOnlyTrigger =
    triggerMessage?.senderType === "contact" &&
    !triggerMessage.text &&
    triggerAttachments.length > 0
  const hasTriggerImage = triggerAttachments.some(
    (attachment) =>
      isSupportedImageMimeType(attachment.mimeType) ||
      attachment.fileType === "image" ||
      attachment.fileType === "gif",
  )
  const hasTriggerDocument = triggerAttachments.some((attachment) =>
    isSupportedDocumentMimeType(attachment.mimeType),
  )

  /**
   * Builds this turn's model context exactly as the reply path reads it (AI
   * context, history and summary, plus the file-only prompt), so a suggestion
   * is composed from the context a real reply would have seen.
   */
  const buildTurnContext = async (
    aiAgentModels: AIAgentModelConfig[],
  ): Promise<{ messages: ModelMessage[]; summary: string }> => {
    const aiContext = await aiContextService.getOrInitContext({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      preferredModels: aiAgentModels,
    })
    const markerMessageId =
      aiContext?.markerMessageId ??
      (
        await findConversationAIContextState({
          conversationId: conversation.id,
          workspaceId: conversation.workspaceId,
        })
      )?.aiContextLastMessageId ??
      null

    let messages: ModelMessage[] = []
    let summary = ""

    if (aiContext) {
      const contextSinceTime =
        getSafeSinceTime(
          contactInbox.lastMessageAt ?? contactInbox.createdAt,
          AI_MESSAGE_HISTORY_LOOKBACK_MS,
        ) ?? new Date(0)
      const newDbMessages = await repo.findAIContextMessages({
        conversationId: conversation.id,
        limit: MAX_CONVERSATION_HISTORY,
        markerMessageId,
        sinceTime: contextSinceTime,
        workspaceId: conversation.workspaceId,
      })

      const newMessages = newDbMessages.flatMap((msg) => {
        if (!msg.text) {
          return []
        }
        let role: "user" | "assistant" | null = null
        if (msg.senderType === "contact") {
          role = "user"
        } else if (msg.senderType === "user" || msg.senderType === "bot") {
          role = "assistant"
        }
        if (!role) {
          return []
        }
        return [
          {
            message: { role, content: msg.text } as ModelMessage,
            messageId: msg.id,
            createdAt: msg.createdAt.getTime(),
          },
        ]
      })

      const refreshedContext =
        newMessages.length > 0
          ? await aiContextService.appendHistory({
              conversationId: conversation.id,
              newMessages,
            })
          : aiContext

      if (refreshedContext) {
        messages = aiContextService.mapContextToModelMessages(
          refreshedContext.history,
        )
        summary = refreshedContext.summary
      }
    }

    if (messages.length === 0) {
      const dbMessages = await repo.findAIContextMessages({
        conversationId: conversation.id,
        limit: 100,
        markerMessageId,
        sinceTime:
          getSafeSinceTime(
            contactInbox.lastMessageAt ?? contactInbox.createdAt,
            AI_MESSAGE_HISTORY_LOOKBACK_MS,
          ) ?? new Date(0),
        workspaceId: conversation.workspaceId,
      })
      const aiHistory = aiContextService.mapDbMessagesToContext(dbMessages)
      messages = aiContextService.mapContextToModelMessages(aiHistory)
    }

    if (isFileOnlyTrigger) {
      messages.push({
        role: aiMessageRoles.enum.user,
        content: getFileOnlyPrompt({
          hasDocument: hasTriggerDocument,
          hasImage: hasTriggerImage,
        }),
      })
    }

    return { messages, summary }
  }

  /**
   * Composes this turn's suggestion while the AI is not allowed to answer. Only
   * a customer turn produces one, and only when it carries something to answer;
   * nothing here sends, so the conversation stays silent.
   */
  const draftPausedTurn = async (
    reason: "ai_paused" | "bot_off",
    pausedReason: Awaited<
      ReturnType<typeof resolveConversationAiPause>
    >["reason"],
  ): Promise<void> => {
    if (!(triggerMessage && messageId)) {
      return
    }
    await composePausedDraft({
      reason,
      conversation,
      contactInbox,
      triggerMessageId: messageId,
      pausedReason,
      draftable: isDraftableTurn(triggerMessage, triggerAttachments.length),
      buildMessages: async (models) => await buildTurnContext(models),
    })
  }

  /**
   * The workspace's default reply flow for a turn the AI did not answer, plus
   * the `message:bot_received` fallback event when it does not fire. A pause
   * removes the AI reply, not this flow: it is what a turn already gets when the
   * agent fails to respond.
   */
  const triggerDefaultReplyForPausedTurn = async (): Promise<void> => {
    const result = await triggerDefaultReplyFlow({
      workspaceId: conversation.workspaceId,
      defaultReplyFlowId: workspace.defaultReply,
      defaultReplyFrequency,
      conversation,
      contactInbox,
      triggerMessageId: messageId,
      triggerMessageCreatedAt: triggerMessage?.createdAt,
      trackingContext: messageId
        ? {
            aiProvider: "none",
            conversationId: conversation.id,
            messageId,
            responseType: "flow",
            startTime: Date.now(),
            triggerType: "bot_response_default_reply_flow_ai_paused",
            workspaceId: conversation.workspaceId,
          }
        : undefined,
    })
    if (result === "triggered" || !messageId) {
      return
    }
    await emit("analytics:dashboard", {
      eventType: "message:bot_received",
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      channel: contactInbox.channel,
      inboxId: contactInbox.inboxId,
      messageId,
      occurredAt: new Date(),
      hasResponse: false,
      responseType: "none",
      routeType: "fallback",
      result: "fallback",
      aiProvider: "none",
      metadata: {
        latency: 0,
        fallbackReason: "ai_paused",
        triggerContext: {
          triggerSource: "worker",
          triggerHandler: "triggerAutomatedResponse",
          triggerType: "bot_response_fallback_ai_paused",
        },
      },
    })
  }

  if (!conversation.botEnabled) {
    // PO decision 2026-12-08 (option A): a switched-off bot keeps stopping the
    // whole automation chain exactly as before — Flow jobs, keywords, the
    // default reply and the AI — but the turn still gets a suggestion a human
    // can use.
    const pause = await resolveConversationAiPause(conversation)
    await draftPausedTurn("bot_off", pause.reason)
    return
  }

  const automatedResponseResult = await automatedResponseService.process({
    conversation,
    contactInbox,
  })
  if (automatedResponseResult.status === "handled") {
    return
  }

  // "Search Products": a message naming products is answered with them,
  // after Keywords and before the global router / AI agent / default reply.
  // Only once Keywords actually read this message and matched nothing — an
  // empty debounce queue means another job took the message, possibly to a
  // Keyword, and a product reply would then be a second answer.
  if (
    automatedResponseResult.status === "noMatch" &&
    triggerMessage?.senderType === "contact" &&
    triggerMessage.text &&
    messageId &&
    (await replyWithMatchingProducts({
      conversation,
      contactInbox,
      messageId,
      text: triggerMessage.text,
    }))
  ) {
    return
  }

  // Keyword/Automated Response has priority only when it handled a message.
  // An empty debounce queue is not proof that the worker's trigger is invalid.
  //
  // Both AI call sites — the Global Router dispatch below and the legacy
  // default agent after it — read one decision per inbound job. A paused
  // conversation must reach no model through either of them, and the second
  // site is unreachable because this returns first (gating only one would
  // leave the AI answering through the other).
  const aiPause = await resolveConversationAiPause(conversation)
  if (aiPause.paused) {
    await draftPausedTurn("ai_paused", aiPause.reason)
    // Flows and keyword replies already ran above (the automated-response chain
    // and product search are before this gate), so the pause removes the AI
    // reply and nothing else.
    await triggerDefaultReplyForPausedTurn()
    return
  }

  if (
    shouldRunGlobalRouterAfterAutomatedResponse(automatedResponseResult) &&
    triggerMessage
  ) {
    const globalRouterResult = await runGlobalRouter({
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      conversationId: conversation.id,
      messageCreatedAt: triggerMessage.createdAt,
      messageId,
      senderType: triggerMessage.senderType,
      text: triggerMessage.text,
      workspaceId: conversation.workspaceId,
      contactInbox,
      conversation,
      defaultReplyFrequency,
      workspace,
    })
    if (shouldStopAutomatedResponseAfterGlobalRouter(globalRouterResult)) {
      return
    }
    if (globalRouterResult === "retryableFailure") {
      const error = new Error("Global Router dispatch failed before completion")
      logger.error(
        {
          err: normalizeError(error),
          conversationId: conversation.id,
          messageId,
          workspaceId: conversation.workspaceId,
        },
        "Global Router dispatch is retryable",
      )
      throw error
    }
  }

  try {
    const aiAgent = await aiAgentService.findDefault(conversation.workspaceId)

    if (!aiAgent) {
      const defaultReplyResult = await triggerDefaultReplyFlow({
        workspaceId: conversation.workspaceId,
        defaultReplyFlowId: workspace.defaultReply,
        defaultReplyFrequency,
        conversation,
        contactInbox,
        triggerMessageId: messageId,
        triggerMessageCreatedAt: triggerMessage?.createdAt,
        trackingContext: messageId
          ? {
              aiProvider: "none",
              conversationId: conversation.id,
              messageId,
              responseType: "flow",
              startTime: Date.now(),
              triggerType: "bot_response_default_reply_flow_no_ai_agent",
              workspaceId: conversation.workspaceId,
            }
          : undefined,
      })
      if (defaultReplyResult !== "triggered" && messageId) {
        await emit("analytics:dashboard", {
          eventType: "message:bot_received",
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          channel: contactInbox.channel,
          inboxId: contactInbox.inboxId,
          messageId,
          occurredAt: new Date(),
          hasResponse: false,
          responseType: "none",
          routeType: "fallback",
          result: "fallback",
          aiProvider: "none",
          metadata: {
            latency: 0,
            fallbackReason: "no_ai_agent",
            triggerContext: {
              triggerSource: "worker",
              triggerHandler: "triggerAutomatedResponse",
              triggerType: "bot_response_fallback_no_ai_agent",
            },
          },
        })
      }
      return
    }

    // An agent with no model list of its own inherits the workspace LLM
    // default, so its conversation context keeps being summarized on a model.
    const aiAgentModels = await aiDefaultsService.resolveModels({
      workspaceId: conversation.workspaceId,
      kind: "llm",
      override: aiAgentProviderModels.parse(aiAgent.models),
    })
    // The same context builder the paused-turn suggestion uses, so a draft and
    // a real reply can never see different history.
    const { messages, summary } = await buildTurnContext(aiAgentModels)

    const sendTyping = () =>
      sendTypingToChannel({
        conversation,
        contactInbox,
        typing: true,
        seconds: 5,
      }).catch((err) => {
        logger.debug(
          { err, conversationId: conversation.id },
          "[automated-response] typing indicator failed",
        )
      })

    sendTyping()
    const typingIntervalId = setInterval(sendTyping, 4000)

    const startTime = Date.now()
    let aiTurn: Awaited<ReturnType<typeof runAgentReply>>
    try {
      aiTurn = await runAgentReply({
        conversation,
        contactInbox,
        channel: contactInbox.channel,
        messages,
        aiAgent,
        triggerMessageId: messageId,
        triggerMessageCreatedAt: triggerMessage?.createdAt,
        fileOnlyTrigger: isFileOnlyTrigger,
        allowedSystemFunctionIds: isFileOnlyTrigger
          ? getFileOnlySystemFunctionIds({
              hasDocument: hasTriggerDocument,
              hasImage: hasTriggerImage,
            })
          : undefined,
        summary,
        defaultReplyFlowId: workspace.defaultReply,
        defaultReplyFrequency,
        workspaceTimezone: workspace.timezone ?? undefined,
      })
    } finally {
      clearInterval(typingIntervalId)
    }

    // CB-77: the chain gave up because the conversation stopped being the AI's
    // to answer (a human replied, someone paused the AI, or the bot was switched
    // off) while a provider was in backoff. That is not a failure: no fallback
    // flow, and CB-78's handoff/fallback reply must not run either.
    if (aiTurn.outcome === "pausedOrBotOff") {
      logger.info(
        {
          conversationId: conversation.id,
          workspaceId: conversation.workspaceId,
          messageId,
        },
        "[automated-response] reply chain stopped because the AI no longer owns the turn",
      )
      return
    }

    const aiResult = aiTurn.result

    if (aiResult && !aiResult.usedFallbackText) {
      // AI produced its own response; bot_received emit happens inside
      // sendChatMessage via trackingContext (first streamed part only).
      return
    }

    if (aiResult?.usedFallbackText) {
      // The tool-call fallback branch inside runAIReply already resolved
      // this — either by sending the default reply flow or the canned
      // fallback text — so don't trigger the default reply flow again here.
      if (messageId) {
        await emit("analytics:dashboard", {
          eventType: "message:bot_received",
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
          channel: contactInbox.channel,
          inboxId: contactInbox.inboxId,
          messageId,
          occurredAt: new Date(),
          hasResponse: true,
          responseType: "ai_agent",
          routeType: "agent",
          result: "fallback",
          aiProvider: aiResult.provider,
          metadata: {
            latency: Date.now() - startTime,
            fallbackReason: "no_intent_match",
            toolStats: aiResult.toolStats,
            triggerContext: {
              triggerSource: "worker",
              triggerHandler: "triggerAutomatedResponse",
              triggerType: "bot_response_ai_agent_fallback_text",
            },
          },
        })
      }
      return
    }

    // AI agent exists but failed to produce any response at all → fallback flow.
    const defaultReplyResult = await triggerDefaultReplyFlow({
      workspaceId: conversation.workspaceId,
      defaultReplyFlowId: workspace.defaultReply,
      defaultReplyFrequency,
      conversation,
      contactInbox,
      triggerMessageId: messageId,
      triggerMessageCreatedAt: triggerMessage?.createdAt,
      trackingContext: messageId
        ? {
            aiProvider: "none",
            conversationId: conversation.id,
            messageId,
            responseType: "flow",
            startTime,
            triggerType: "bot_response_default_reply_flow_ai_failed",
            workspaceId: conversation.workspaceId,
          }
        : undefined,
    })
    if (defaultReplyResult !== "triggered" && messageId) {
      await emit("analytics:dashboard", {
        eventType: "message:bot_received",
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        channel: contactInbox.channel,
        inboxId: contactInbox.inboxId,
        messageId,
        occurredAt: new Date(),
        hasResponse: false,
        responseType: "ai_agent",
        routeType: "agent",
        result: "fallback",
        aiProvider: "none",
        metadata: {
          latency: Date.now() - startTime,
          fallbackReason: "no_intent_match",
          triggerContext: {
            triggerSource: "worker",
            triggerHandler: "triggerAutomatedResponse",
            triggerType: "bot_response_ai_agent_failed",
          },
        },
      })
    }
  } catch (error) {
    const normalizedError = normalizeError(error)
    logger.error(
      {
        err: normalizedError,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
      },
      "[automated-response] triggerAutomatedResponse failed",
    )
    if (isMessageStorageError(error)) {
      throw error
    }
  }
}

function getFileOnlySystemFunctionIds(input: {
  hasDocument: boolean
  hasImage: boolean
}): string[] {
  const systemFunctionIds: string[] = []

  if (input.hasImage) {
    systemFunctionIds.push(systemFunctionNames.imageReader)
  }

  if (input.hasDocument) {
    systemFunctionIds.push(systemFunctionNames.documentReader)
  }

  return systemFunctionIds
}

function getFileOnlyPrompt(input: {
  hasDocument: boolean
  hasImage: boolean
}): string {
  if (input.hasImage && !input.hasDocument) {
    return "I uploaded an image. Please analyze it, provide a short summary, then ask what specific detail I want to know more about."
  }

  if (input.hasDocument && !input.hasImage) {
    return "I uploaded a document. Please read it, provide a short summary, then ask what specific part I want to know more about."
  }

  return "I uploaded one or more files. Please inspect the supported attachment, provide a short summary, then ask what specific detail I want to know more about."
}
