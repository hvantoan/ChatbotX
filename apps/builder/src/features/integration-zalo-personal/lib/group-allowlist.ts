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

export const GROUP_REPLY_MODE_LABEL_KEYS = {
  all: "fields.zalo_personal.groupReplyModeAll",
  mentions: "fields.zalo_personal.groupReplyModeMentions",
  allowlist: "fields.zalo_personal.groupReplyModeAllowlist",
  disabled: "fields.zalo_personal.groupReplyModeDisabled",
} as const satisfies Record<ZaloPersonalGroupReplyConfig["mode"], string>

export function isGroupReplyMode(
  value: unknown,
): value is ZaloPersonalGroupReplyConfig["mode"] {
  return (
    typeof value === "string" &&
    Object.hasOwn(GROUP_REPLY_MODE_LABEL_KEYS, value)
  )
}

export function resolveGroupReplyModeLabelKey(mode?: string | null) {
  if (isGroupReplyMode(mode)) {
    return GROUP_REPLY_MODE_LABEL_KEYS[mode]
  }
  return GROUP_REPLY_MODE_LABEL_KEYS.all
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
