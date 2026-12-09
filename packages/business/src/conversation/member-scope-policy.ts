import type { ConversationModel } from "@inboxos.io/database/types"
import { notFoundException } from "../errors"

export type ConversationMemberScope = {
  chatScope: "all" | "assigned" | "none"
  /** Inbox teams the member belongs to; only populated for `assigned`. */
  teamIds: string[]
  userId: string
}

type ConversationAssignment = Pick<
  ConversationModel,
  "assignedUserId" | "assignedInboxTeamId"
>

/** Whether one conversation falls inside the member's assignment scope. */
export const allowsConversationMemberScope = (
  scope: ConversationMemberScope | undefined,
  conversation: ConversationAssignment,
): boolean => {
  if (!scope || scope.chatScope === "all") {
    return true
  }
  if (scope.chatScope === "none") {
    return false
  }
  return (
    conversation.assignedUserId === scope.userId ||
    (conversation.assignedInboxTeamId !== null &&
      scope.teamIds.includes(conversation.assignedInboxTeamId))
  )
}

/** A query-scope fragment for the member's assignment scope. */
export const conversationMemberScopeWhere = (
  scope: ConversationMemberScope | undefined,
): Record<string, unknown> | undefined => {
  if (!scope || scope.chatScope === "all") {
    return
  }
  if (scope.chatScope === "none") {
    throw notFoundException("Conversation not found")
  }
  return {
    OR: [
      { assignedUserId: scope.userId },
      ...(scope.teamIds.length > 0
        ? [{ assignedInboxTeamId: { in: scope.teamIds } }]
        : []),
    ],
  }
}
