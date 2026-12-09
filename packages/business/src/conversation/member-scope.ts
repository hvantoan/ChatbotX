import type { WorkspaceMemberPermissions } from "@inboxos.io/database/partials"
import { inboxTeamService } from "../enterprise/inbox-team/service"
import { hasContactsAccess } from "../workspace-member/permissions"
import {
  allowsConversationMemberScope,
  type ConversationMemberScope,
  conversationMemberScopeWhere,
} from "./member-scope-policy"

export type { ConversationMemberScope } from "./member-scope-policy"

const resolve = async (input: {
  workspaceId: string
  userId: string
  permissions: WorkspaceMemberPermissions
}): Promise<ConversationMemberScope> => {
  const { workspaceId, userId, permissions } = input
  if (!hasContactsAccess(permissions)) {
    return { chatScope: "none", teamIds: [], userId }
  }
  if (permissions.superAdmin === true || !permissions.onlyAssignedContacts) {
    return { chatScope: "all", teamIds: [], userId }
  }
  const teamIds = await inboxTeamService.listTeamIdsByUserId({
    workspaceId,
    userId,
  })
  return { chatScope: "assigned", teamIds, userId }
}

export const conversationMemberScope = {
  allows: allowsConversationMemberScope,
  resolve,
  where: conversationMemberScopeWhere,
}
