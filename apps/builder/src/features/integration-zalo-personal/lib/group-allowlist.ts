import type { ZaloPersonalGroupReplyConfig } from "@inboxos.io/database/schema"

export type SyncedGroupForAllowlist = {
  groupId: string
  name: string
  totalMember: number
}

export function buildAllowedGroupOptions(
  groups: SyncedGroupForAllowlist[],
): Array<{ label: string; value: string }> {
  return groups.map((group) => ({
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
  const syncedIds = new Set(syncedGroups.map((group) => group.groupId))
  return allowedGroupIds.filter((id) => !syncedIds.has(id))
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
