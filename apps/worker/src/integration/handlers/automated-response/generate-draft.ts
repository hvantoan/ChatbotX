import {
  autoReplyUnrepliedService,
  getContactInputAttachments,
  workspaceService,
} from "@inboxos.io/business"
import {
  createMessageRepository,
  getSafeSinceTime,
} from "@inboxos.io/database/repositories"
import type { AIJobGenerateAiDraft } from "@inboxos.io/worker-config"
import { detectConversationAndContactInbox } from "../../../lib/db"
import { logger } from "../../../lib/logger"
import { TRIGGER_MESSAGE_LOOKBACK_MS } from "../shared/trigger-message"
import { composePausedDraft, resolveConversationAiPause } from "./ai-pause"
import {
  buildAutomatedResponseTurnContext,
  isDraftableTurn,
  isSupportedDocumentMimeType,
  isSupportedImageMimeType,
} from "./turn-context"

/**
 * Tạo một bản nháp AI theo yêu cầu thủ công (ví dụ từ nút "Tạo nháp AI" trên
 * thông báo lỗi fallback), tuyệt đối không tự động gửi tin nhắn ra kênh.
 */
export async function generateAiDraft(
  data: AIJobGenerateAiDraft["data"],
): Promise<void> {
  const { workspaceId, conversationId, triggerMessageId } = data

  const candidate =
    await autoReplyUnrepliedService.findLatestIncomingForConversation({
      workspaceId,
      conversationId,
      messageId: triggerMessageId,
    })
  if (!candidate) {
    logger.info(
      { workspaceId, conversationId, triggerMessageId },
      "[ai-draft] skipped manual draft: no incoming contact message found",
    )
    return
  }

  const { conversation, contactInbox } =
    await detectConversationAndContactInbox({
      conversationId,
      contactInboxId: candidate.contactInboxId,
    })

  const workspace = await workspaceService.findById({
    id: conversation.workspaceId,
  })
  if (!workspaceService.isActiveNow(workspace)) {
    return
  }

  const repo = await createMessageRepository()
  const triggerMessage = await repo.findTriggerMessage({
    id: candidate.messageId,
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
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        messageId: candidate.messageId,
      },
      "[ai-draft] skipped manual draft: trigger message not found",
    )
    return
  }

  const triggerAttachments = getContactInputAttachments(triggerMessage)
  const isFileOnlyTrigger =
    triggerMessage.senderType === "contact" &&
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

  const pause = await resolveConversationAiPause(conversation)
  const reason = conversation.botEnabled ? "ai_paused" : "bot_off"

  await composePausedDraft({
    reason,
    conversation,
    contactInbox,
    triggerMessageId: candidate.messageId,
    pausedReason: pause.reason,
    isManualDraft: true,
    draftable: isDraftableTurn(triggerMessage, triggerAttachments.length),
    buildMessages: async (aiAgentModels) =>
      await buildAutomatedResponseTurnContext({
        aiAgentModels,
        conversation,
        contactInbox,
        repo,
        isFileOnlyTrigger,
        hasTriggerDocument,
        hasTriggerImage,
      }),
  })
}
