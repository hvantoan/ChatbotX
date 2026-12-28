import type { ConversationHandlers } from "@inboxos.io/sdk"
import { gatewayClient } from "../lib/gateway-client"
import { logger } from "../lib/logger"
import type { ZaloPersonalAuthValue } from "../schema"
import { resolveTargetThread } from "./message/outgoing-message"

const sendTyping: ConversationHandlers<ZaloPersonalAuthValue>["sendTyping"] =
  async (props) => {
    const {
      ctx,
      data: { contact, typing },
    } = props
    if (!typing) {
      return
    }
    const { threadId, threadType } = resolveTargetThread(contact.sourceId)
    try {
      await gatewayClient.sendTyping({
        zaloUid: ctx.auth.zaloUid,
        threadId,
        threadType,
      })
    } catch (err) {
      logger.debug(
        { err, threadId, threadType, zaloUid: ctx.auth.zaloUid },
        "Zalo Personal sendTyping failed",
      )
    }
  }

export const conversationHandlers = {
  sendTyping,
}
