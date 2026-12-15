"use server"

import {
  contactInboxService,
  conversationMemberScope,
  conversationService,
} from "@inboxos.io/business"
import { notFoundException } from "@inboxos.io/business/errors"
import { zodBigintAsString } from "@inboxos.io/utils"
import { z } from "zod"
import {
  type WorkspaceIdAndIdRequestParams,
  type WorkspaceIdRequestParams,
  workspaceIdAndIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import {
  workspaceActionClient,
  workspaceActionClientAllowExpired,
} from "@/lib/safe-action"
import {
  getZaloPersonalGroupMembersByInbox,
  listZaloPersonalSyncedGroups,
  refreshZaloPersonalGroupMembersByInbox,
} from "../lib/zalo-personal-group-members"

const groupMembersRequest = z.object({
  inboxId: zodBigintAsString(),
  groupId: z.string().min(1),
})

type WorkspaceActionContext = {
  user: { id: string }
  workspaceMemberPermissions: Parameters<
    typeof conversationMemberScope.resolve
  >[0]["permissions"]
}

async function assertGroupConversationAccess(input: {
  workspaceId: string
  inboxId: string
  groupId: string
  ctx: WorkspaceActionContext
}): Promise<void> {
  const { workspaceId, inboxId, groupId, ctx } = input
  const contactInbox = await contactInboxService.findLatestBySource({
    workspaceId,
    inboxId,
    sourceId: `group:${groupId}`,
  })
  if (!contactInbox) {
    throw notFoundException("Conversation not found")
  }
  const conversation = await conversationService.findByContactWithInboxes({
    workspaceId,
    contactId: contactInbox.contactId,
  })
  if (!conversation) {
    throw notFoundException("Conversation not found")
  }
  if (
    !conversation.contactInboxes.some(
      (inbox) => inbox.id === contactInbox.id,
    )
  ) {
    throw notFoundException("Conversation not found")
  }
  const scope = await conversationMemberScope.resolve({
    workspaceId,
    userId: ctx.user.id,
    permissions: ctx.workspaceMemberPermissions,
  })
  if (!conversationMemberScope.allows(scope, conversation)) {
    throw notFoundException("Conversation not found")
  }
}

export const listZaloPersonalGroupMembersAction =
  workspaceActionClientAllowExpired
    .bindArgsSchemas(workspaceIdrequestParams)
    .inputSchema(groupMembersRequest)
    .action(
      async ({
        ctx,
        bindArgsParsedInputs: [workspaceId],
        parsedInput,
      }: {
        ctx: WorkspaceActionContext
        bindArgsParsedInputs: WorkspaceIdRequestParams
        parsedInput: z.infer<typeof groupMembersRequest>
      }) => {
        await assertCurrentUserCanAccessChatbot(workspaceId)
        await assertGroupConversationAccess({
          workspaceId,
          inboxId: parsedInput.inboxId,
          groupId: parsedInput.groupId,
          ctx,
        })
        const result = await getZaloPersonalGroupMembersByInbox({
          workspaceId,
          inboxId: parsedInput.inboxId,
          groupId: parsedInput.groupId,
        })
        if (!result) {
          throw new Error("Zalo Personal channel not found")
        }
        return result
      },
    )

export const refreshZaloPersonalGroupMembersAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(groupMembersRequest)
  .action(
    async ({
      ctx,
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
    }: {
      ctx: WorkspaceActionContext
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: z.infer<typeof groupMembersRequest>
    }) => {
      await assertCurrentUserCanAccessChatbot(workspaceId)
      await assertGroupConversationAccess({
        workspaceId,
        inboxId: parsedInput.inboxId,
        groupId: parsedInput.groupId,
        ctx,
      })
      const result = await refreshZaloPersonalGroupMembersByInbox({
        workspaceId,
        inboxId: parsedInput.inboxId,
        groupId: parsedInput.groupId,
      })
      if (!result) {
        throw new Error("Zalo Personal channel not found")
      }
      return result
    },
  )

export const listZaloPersonalGroupsAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      await assertCurrentUserCanAccessChatbot(workspaceId)
      const result = await listZaloPersonalSyncedGroups({
        workspaceId,
        integrationId,
      })
      if (!result) {
        throw new Error("Zalo Personal channel not found")
      }
      return result
    },
  )
