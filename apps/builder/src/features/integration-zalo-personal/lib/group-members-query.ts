import { listZaloPersonalGroupMembersAction } from "../actions/group-members.action"

export const zaloPersonalGroupMembersQueryKey = (
  workspaceId: string,
  inboxId: string,
  groupId: string,
) => ["zalo-personal-group-members", workspaceId, inboxId, groupId] as const

export async function fetchZaloPersonalGroupMembers({
  workspaceId,
  inboxId,
  groupId,
  fallbackErrorMessage,
}: {
  workspaceId: string
  inboxId: string
  groupId: string
  fallbackErrorMessage: string
}) {
  const result = await listZaloPersonalGroupMembersAction(workspaceId, {
    inboxId,
    groupId,
  })
  if (!result?.data) {
    throw new Error(result?.serverError ?? fallbackErrorMessage)
  }
  return result.data
}
