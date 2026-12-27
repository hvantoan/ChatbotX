import { getAutomatedResponseQueueKey } from "@inboxos.io/automated-response"
import { autoReplyUnrepliedService } from "@inboxos.io/business"
import { simpleQueue } from "@inboxos.io/redis"
import type { AIJobReplyIfUnreplied } from "@inboxos.io/worker-config"
import { logger } from "../../../lib/logger"
import { processAutomatedResponse } from "./index"

const MESSAGE_QUEUE_TTL_SECONDS = 60 * 60

/**
 * Kiểm tra tin nhắn mới nhất của hội thoại sau khi bật lại bot; nếu là tin nhắn
 * khách hàng chưa được trả lời và có nội dung phản hồi được thì chạy ngay luồng
 * trả lời tự động.
 */
export async function replyIfUnreplied(
  data: AIJobReplyIfUnreplied["data"],
): Promise<void> {
  const candidate =
    await autoReplyUnrepliedService.findLatestUnrepliedForConversation({
      workspaceId: data.workspaceId,
      conversationId: data.conversationId,
    })

  if (!(candidate?.botEnabled && candidate.hasAnswerableContent)) {
    return
  }

  const key = getAutomatedResponseQueueKey({
    conversationId: candidate.conversationId,
    contactInboxId: candidate.contactInboxId,
  })
  await simpleQueue.clear(key)
  await simpleQueue.enqueue(key, candidate.messageId, MESSAGE_QUEUE_TTL_SECONDS)

  logger.info(
    {
      workspaceId: data.workspaceId,
      conversationId: candidate.conversationId,
      messageId: candidate.messageId,
    },
    "replyIfUnreplied: triggering automated response for unanswered message",
  )

  await processAutomatedResponse({
    conversationId: candidate.conversationId,
    contactInboxId: candidate.contactInboxId,
    messageId: candidate.messageId,
  })
}
