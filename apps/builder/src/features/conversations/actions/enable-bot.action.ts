"use server"

import {
  autoReplyUnrepliedService,
  transferConversationsToBot,
} from "@inboxos.io/business"
import type { UserModel } from "@inboxos.io/database/types"
import {
  type BulkUpdateIdsRequest,
  bulkUpdateIdsRequest,
  type WorkspaceIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"

export const enableBotAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(bulkUpdateIdsRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
      ctx,
    }: {
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: BulkUpdateIdsRequest
      ctx: { user: UserModel }
    }): Promise<{ hasUnrepliedCustomerMessage: boolean | null }> => {
      await transferConversationsToBot({
        workspaceId,
        ids: parsedInput.ids,
        userId: ctx.user.id,
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "enableBotAction",
          triggerType: "conversation_transferred_to_bot",
        },
      })

      if (parsedInput.ids.length !== 1) {
        return { hasUnrepliedCustomerMessage: null }
      }

      const conversationId = parsedInput.ids[0]
      if (!conversationId) {
        return { hasUnrepliedCustomerMessage: null }
      }

      try {
        const candidate =
          await autoReplyUnrepliedService.findLatestUnrepliedForConversation({
            workspaceId,
            conversationId,
          })
        return {
          hasUnrepliedCustomerMessage: Boolean(candidate?.hasAnswerableContent),
        }
      } catch {
        return { hasUnrepliedCustomerMessage: null }
      }
    },
  )
