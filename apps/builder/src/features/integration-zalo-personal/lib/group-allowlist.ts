import type { ZaloPersonalGroupReplyConfig } from "@inboxos.io/database/schema"

export type SyncedGroupForAllowlist = {
  groupId: string
  name: string
  totalMember: number
  membershipStatus?: "active" | "left" | "not_found"
}

const isSelectableGroup = (group: SyncedGroupForAllowlist): boolean =>
  (group.membershipStatus ?? "active") === "active"

export function buildAllowedGroupOptions(
  groups: SyncedGroupForAllowlist[],
): Array<{ label: string; value: string }> {
  return groups.filter(isSelectableGroup).map((group) => ({
    label:
      group.totalMember > 0
        ? `${group.name} · ${group.totalMember} · ${group.groupId}`
        : `${group.name} · ${group.groupId}`,
    value: group.groupId,
  }))
}

export function resolveUnknownGroupIds(
  allowedGroupIds: string[],
  syncedGroups: SyncedGroupForAllowlist[],
): string[] {
  const selectableIds = new Set(
    syncedGroups.filter(isSelectableGroup).map((group) => group.groupId),
  )
  return allowedGroupIds.filter((id) => !selectableIds.has(id))
}

export function buildGroupReplyConfigPayload(
  mode: ZaloPersonalGroupReplyConfig["mode"],
  allowedGroupIds: string[],
): ZaloPersonalGroupReplyConfig {
  return {
    mode,
    ...(mode === "allowlist" ? { allowedGroupIds: [...allowedGroupIds] } : {}),
  }
}
