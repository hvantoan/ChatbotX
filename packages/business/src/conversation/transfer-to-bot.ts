import { AIJobAction, aiAgentQueue } from "@inboxos.io/worker-config"
import { aiPauseService } from "../ai-pause/service"
import { logger } from "../logger"
import { conversationService, type TriggerContext } from "./service"

/**
 * Chuyển hội thoại cho bot khi người dùng hoặc API chủ động bật bot:
 * bật `botEnabled`, gỡ tạm dừng AI nếu không phải kill switch hay lịch pause,
 * rồi đẩy job kiểm tra tin nhắn chưa trả lời để bot phản hồi ngay.
 */
export async function transferConversationsToBot(props: {
  workspaceId: string
  ids: string[]
  userId?: string
  triggerContext: TriggerContext
}): Promise<void> {
  const { workspaceId, ids, userId, triggerContext } = props
  if (ids.length === 0) {
    return
  }

  const conversations = await conversationService.findManyByIds({
    workspaceId,
    ids,
  })
  if (conversations.length === 0) {
    return
  }

  await conversationService.enableBotState({
    workspaceId,
    conversations,
    userId,
    triggerContext,
  })

  const conversationIds = conversations.map((conversation) => conversation.id)

  try {
    const states = await aiPauseService.resolveMany({
      workspaceId,
      conversationIds,
    })

    for (const [index, conversationId] of conversationIds.entries()) {
      const state = states[index]
      if (
        state?.paused &&
        state.reason !== "kill_switch" &&
        state.reason !== "schedule"
      ) {
        await aiPauseService.resumeConversation({
          workspaceId,
          conversationId,
          pausedByUserId: userId ?? null,
          skipReplyIfUnreplied: true,
        })
      }
    }
  } catch (err) {
    logger.error(
      { err, workspaceId, conversationIds },
      "transferConversationsToBot: failed to lift AI pause",
    )
  }

  await Promise.all(
    conversationIds.map(async (conversationId) => {
      try {
        await aiAgentQueue.add(
          AIJobAction.replyIfUnreplied,
          {
            type: AIJobAction.replyIfUnreplied,
            data: {
              workspaceId,
              conversationId,
            },
          },
          {
            jobId: `reply-if-unreplied-${conversationId}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        )
      } catch (err) {
        logger.error(
          { err, workspaceId, conversationId },
          "transferConversationsToBot: failed to enqueue replyIfUnreplied",
        )
      }
    }),
  )
}
