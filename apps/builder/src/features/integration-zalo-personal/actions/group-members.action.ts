"use server"

import { zodBigintAsString } from "@inboxos.io/utils"
import { z } from "zod"
import {
  type WorkspaceIdAndIdRequestParams,
  type WorkspaceIdRequestParams,
  workspaceIdAndIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  getZaloPersonalGroupMembersByInbox,
  listZaloPersonalSyncedGroups,
} from "../lib/zalo-personal-group-members"

const groupMembersRequest = z.object({
  inboxId: zodBigintAsString(),
  groupId: z.string().min(1),
})

export const listZaloPersonalGroupMembersAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(groupMembersRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
    }: {
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: z.infer<typeof groupMembersRequest>
    }) => {
      await assertCurrentUserCanAccessChatbot(workspaceId)
      const result = await getZaloPersonalGroupMembersByInbox({
        workspaceId,
        inboxId: parsedInput.inboxId,
        groupId: parsedInput.groupId,
        refresh: false,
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
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
    }: {
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: z.infer<typeof groupMembersRequest>
    }) => {
      await assertCurrentUserCanAccessChatbot(workspaceId)
      const result = await getZaloPersonalGroupMembersByInbox({
        workspaceId,
        inboxId: parsedInput.inboxId,
        groupId: parsedInput.groupId,
        refresh: true,
      })
      if (!result) {
        throw new Error("Zalo Personal channel not found")
      }
      return result
    },
  )

export const listZaloPersonalGroupsAction = workspaceActionClient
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
