import {
  conversationMemberScope,
  conversationService,
} from "@inboxos.io/business"
import { notFoundException } from "@inboxos.io/business/errors"
import type {
  UserModel,
  WorkspaceMemberModel,
  WorkspaceModel,
} from "@inboxos.io/database/types"
import { ORPCError } from "@orpc/server"
import { hasContactsAccess } from "@/lib/auth/permission-routes"

/** The slice of the session oRPC context these guards read. */
type WorkspaceCaller = {
  workspace: Pick<WorkspaceModel, "id" | "ownerId">
  workspaceMember: Pick<WorkspaceMemberModel, "userId" | "permissions">
  user: Pick<UserModel, "id">
}

/**
 * Channel settings, workspace settings and the kill switch are owner-or-admin
 * only (hiện thực hoá "owner or admin" bằng `superAdmin`, the permission flag
 * this product calls admin; the workspace owner always passes). A plain agent
 * gets 403 — a `FORBIDDEN` ORPCError, the same shape `middlewares/auth.ts`
 * throws, so the UI's generic 403 mapping handles it.
 *
 * The public API is workspace-level by construction (an API token belongs to
 * the workspace, and only a superAdmin can mint one), so this guard lives on
 * the session API only.
 */
export function assertWorkspaceAdmin(context: WorkspaceCaller): void {
  const permissions = context.workspaceMember.permissions
  const isOwner = context.workspace.ownerId === context.user.id
  if (isOwner || permissions.superAdmin === true) {
    return
  }
  throw new ORPCError("FORBIDDEN", {
    message: "Workspace owner or admin permission required",
  })
}

/**
 * Replying in the inbox needs inbox access — the same rule the inbox itself
 * (and every conversation mutation behind it) uses, so a member with neither
 * `contacts` nor `onlyAssignedContacts` cannot pause or resume the AI either.
 */
export function assertInboxReplyAccess(context: WorkspaceCaller): void {
  if (hasContactsAccess(context.workspaceMember.permissions)) {
    return
  }
  throw new ORPCError("FORBIDDEN", {
    message: "Inbox permission required",
  })
}

/**
 * The conversation must be one this member may reply to: inbox access above,
 * plus the conversation scope for an `onlyAssignedContacts` member. A
 * conversation of another workspace (or one outside the member's scope) is
 * "not found", never a permission error that would confirm it exists.
 */
export async function assertConversationReplyAccess(
  context: WorkspaceCaller,
  conversationId: string,
): Promise<void> {
  assertInboxReplyAccess(context)
  const conversation = await conversationService.findByOrFail({
    where: { id: conversationId, workspaceId: context.workspace.id },
  })
  const scope = await conversationMemberScope.resolve({
    workspaceId: context.workspace.id,
    userId: context.workspaceMember.userId,
    permissions: context.workspaceMember.permissions,
  })
  if (!conversationMemberScope.allows(scope, conversation)) {
    throw notFoundException("Conversation not found")
  }
}
