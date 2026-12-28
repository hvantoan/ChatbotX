import {
  AI_MESSAGE_HISTORY_LOOKBACK_MS,
  MAX_CONVERSATION_HISTORY,
} from "@inboxos.io/ai"
import { aiContextService } from "@inboxos.io/ai/server"
import type { AIAgentModelConfig } from "@inboxos.io/database/partials"
import { aiMessageRoles } from "@inboxos.io/database/partials"
import {
  type createMessageRepository,
  findConversationAIContextState,
  getSafeSinceTime,
} from "@inboxos.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import {
  DOCX_MIME_TYPES,
  IMAGE_MIME_TYPES,
  PDF_MIME_TYPES,
} from "@inboxos.io/sdk"
import type { ModelMessage } from "ai"

const SUPPORTED_DOCUMENT_MIME_TYPES = new Set<string>([
  ...PDF_MIME_TYPES,
  ...DOCX_MIME_TYPES,
])
const SUPPORTED_IMAGE_MIME_TYPES = new Set<string>(IMAGE_MIME_TYPES)

function normalizeMimeType(value: string): string {
  return value.toLowerCase().split(";")[0]?.trim() ?? ""
}

export function isSupportedDocumentMimeType(mimeType: string): boolean {
  return SUPPORTED_DOCUMENT_MIME_TYPES.has(normalizeMimeType(mimeType))
}

export function isSupportedImageMimeType(mimeType: string): boolean {
  return SUPPORTED_IMAGE_MIME_TYPES.has(normalizeMimeType(mimeType))
}

export function isDraftableTurn(
  triggerMessage: { senderType?: string | null; text?: string | null },
  attachmentCount: number,
): boolean {
  return (
    triggerMessage.senderType === "contact" &&
    (Boolean(triggerMessage.text) || attachmentCount > 0)
  )
}

export function getFileOnlyPrompt(input: {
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

type MessageRepository = Awaited<ReturnType<typeof createMessageRepository>>

/**
 * Dựng ngữ cảnh hội thoại cho lượt AI (lịch sử, tóm tắt và prompt tệp đính kèm)
 * dùng chung cho trả lời tự động, nháp khi tạm dừng và tạo nháp thủ công.
 */
export async function buildAutomatedResponseTurnContext(input: {
  aiAgentModels: AIAgentModelConfig[]
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  repo: MessageRepository
  isFileOnlyTrigger: boolean
  hasTriggerDocument: boolean
  hasTriggerImage: boolean
}): Promise<{ messages: ModelMessage[]; summary: string }> {
  const {
    aiAgentModels,
    conversation,
    contactInbox,
    repo,
    isFileOnlyTrigger,
    hasTriggerDocument,
    hasTriggerImage,
  } = input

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
