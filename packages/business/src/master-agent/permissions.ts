import type { WorkspaceMemberPermissions } from "@inboxos.io/database/partials"

/**
 * The Master Agent's two permission levels, already normalized: `manage`
 * implies `use`, and a `superAdmin` holds both. Every gate (builder pages, the
 * public API, the launcher's visibility) reads this shape instead of testing
 * the raw flags, so the implication rule lives in exactly one place.
 */
export type MasterAgentPermission = {
  use: boolean
  manage: boolean
}

type MasterAgentPermissionInput = Partial<
  Pick<
    WorkspaceMemberPermissions,
    "superAdmin" | "masterAgentUse" | "masterAgentManage"
  >
>

/**
 * `permissions` is a jsonb column that predates the Master Agent keys, so a
 * stored row may carry neither flag: a missing key reads as `false` (fail
 * closed), never as an inherited grant. Members invited before this feature
 * were backfilled with `masterAgentManage` when they had `flows`.
 */
export function normalizeMasterAgentPermissions(
  permissions: MasterAgentPermissionInput | null | undefined,
): MasterAgentPermission {
  if (!permissions) {
    return { use: false, manage: false }
  }
  if (permissions.superAdmin === true) {
    return { use: true, manage: true }
  }
  const manage = permissions.masterAgentManage === true
  return { use: manage || permissions.masterAgentUse === true, manage }
}
