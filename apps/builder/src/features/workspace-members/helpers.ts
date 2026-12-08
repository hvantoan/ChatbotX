import {
  FULL_WORKSPACE_MEMBER_PERMISSIONS,
  resolveMemberPermissions,
} from "@inboxos.io/business/workspace-member/permissions"
import type {
  WorkspaceMemberNotificationTypes,
  WorkspaceMemberPermissions,
} from "@inboxos.io/database/partials"
import { isCommunity } from "@/env"

// Re-exported so existing builder call sites (the update form) keep importing
// it from here, while the implementation lives in the business layer next to
// `resolveMemberPermissions` — one copy, shared with the service.
export { normalizeContactsPermissions } from "@inboxos.io/business/workspace-member/permissions"

export function getSuperAdminPermissions(): WorkspaceMemberPermissions {
  return { ...FULL_WORKSPACE_MEMBER_PERMISSIONS }
}

/**
 * The permissions rule for adding somebody to this workspace, resolved once in
 * the app layer: community edition forces the full set, otherwise the contacts
 * flags are reconciled. The implementation is the business layer's
 * `resolveMemberPermissions`; this wrapper only supplies the edition.
 */
export function resolveInvitedMemberPermissions(
  permissions: WorkspaceMemberPermissions,
): WorkspaceMemberPermissions {
  return resolveMemberPermissions(permissions, {
    communityEdition: isCommunity(),
  })
}

export function isEnableAtLeastOneNotification(
  notificationTypes: Partial<WorkspaceMemberNotificationTypes>,
) {
  return (
    notificationTypes.notifyAdmin ||
    notificationTypes.newMessageToHuman ||
    notificationTypes.newOrder
  )
}
