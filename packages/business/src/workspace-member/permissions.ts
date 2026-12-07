import type { WorkspaceMemberPermissions } from "@inboxos.io/database/partials"

/**
 * Every `WorkspaceMemberPermissions` flag set to `true`. Used by the
 * superAdmin-invite helper and by the synthetic platform-support membership
 * (`buildSupportMembership` in `./synthetic.ts`) — both need a full-access
 * permission set with no read-only mode.
 */
export const FULL_WORKSPACE_MEMBER_PERMISSIONS: WorkspaceMemberPermissions =
  Object.freeze({
    superAdmin: true,
    analytics: true,
    flows: true,
    contacts: true,
    onlyAssignedContacts: true,
    emailAndPhone: true,
    broadcast: true,
    ecommerce: true,
    masterAgentUse: true,
    masterAgentManage: true,
  })

/**
 * Lives in the business layer so `whatsapp-call/voip-call-service.ts` can
 * reuse the ONE permission rule instead of duplicating it. `permissions`
 * accepts a possibly-partial object (the jsonb column defaults to `{}`) so a
 * missing key fails closed, never open.
 */
export type PermissionsInput =
  | WorkspaceMemberPermissions
  | Record<string, unknown>

export type WorkspacePermissionKey = keyof WorkspaceMemberPermissions

export function hasWorkspacePermission(
  permissions: PermissionsInput,
  key: WorkspacePermissionKey,
): boolean {
  return permissions.superAdmin === true || permissions[key] === true
}

/**
 * The two contacts flags are mutually exclusive in the UI: full contacts
 * access implies `onlyAssignedContacts: false`. Stored values are reconciled
 * through this one rule, shared by the builder's update form and every
 * "add somebody" path.
 */
export function normalizeContactsPermissions(
  permissions: WorkspaceMemberPermissions,
): WorkspaceMemberPermissions {
  return {
    ...permissions,
    onlyAssignedContacts: permissions.contacts
      ? false
      : permissions.onlyAssignedContacts,
  }
}

/**
 * The one "permissions a newly added member gets" rule, shared by the
 * invite-link action, `workspaceMemberService.createAccountAndAdd` and the
 * public `workspaceMembers.createAccount` procedure. Community edition has no
 * granular permissions (every member is a super admin) and is deliberately
 * NOT re-normalized: its full set carries both `contacts` and
 * `onlyAssignedContacts`, and normalizing it after the override would clear
 * the latter for no reason.
 *
 * The edition is passed in as plain data rather than read here, so this stays
 * free of any app/runtime import and both callers decide it once
 * (`isCommunity()` in the builder).
 */
export function resolveMemberPermissions(
  permissions: WorkspaceMemberPermissions,
  options: { communityEdition: boolean },
): WorkspaceMemberPermissions {
  return options.communityEdition
    ? { ...FULL_WORKSPACE_MEMBER_PERMISSIONS }
    : normalizeContactsPermissions(permissions)
}

/** Shared "Contacts / Inbox" access rule: full contacts access OR
 * assigned-only access; superAdmin bypasses via `hasWorkspacePermission`. */
export function hasContactsAccess(permissions: PermissionsInput): boolean {
  return (
    hasWorkspacePermission(permissions, "contacts") ||
    hasWorkspacePermission(permissions, "onlyAssignedContacts")
  )
}
