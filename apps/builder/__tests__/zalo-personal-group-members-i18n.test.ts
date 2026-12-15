// @vitest-environment node
import { describe, expect, test } from "vitest"
import en from "../messages/en.json"
import vi from "../messages/vi.json"

const REQUIRED_KEYS = [
  "allowedGroups",
  "allowedGroupsPlaceholder",
  "allowedGroupsEmpty",
  "allowedGroupsLoadError",
  "unknownGroupChip",
  "removeAllowedGroup",
  "close",
  "groupMembers.tabTitle",
  "groupMembers.searchPlaceholder",
  "groupMembers.searchEmpty",
  "groupMembers.refresh",
  "groupMembers.refreshCooldown",
  "groupMembers.syncedAt",
  "groupMembers.neverSynced",
  "groupMembers.staleSession",
  "groupMembers.staleNotice",
  "groupMembers.rateLimited",
  "groupMembers.upstreamError",
  "groupMembers.partialNotice",
  "groupMembers.membershipLeft",
  "groupMembers.membershipNotFound",
  "groupMembers.roleOwner",
  "groupMembers.roleAdmin",
  "groupMembers.roleMember",
  "groupMembers.copyUid",
  "groupMembers.uidCopied",
  "groupMembers.loadError",
  "groupMembers.empty",
  "groupMembers.retry",
] as const

const hasKey = (messages: unknown, key: string): boolean => {
  let current: unknown = messages
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) {
      return false
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current !== undefined
}

describe("Zalo Personal group members i18n", () => {
  test.each([
    "en",
    "vi",
  ] as const)("%s carries every new string key", (locale) => {
    const messages = locale === "en" ? en : vi
    const missing = REQUIRED_KEYS.filter(
      (key) => !hasKey(messages.fields.zalo_personal, key),
    )
    expect(missing).toEqual([])
  })

  test("Vietnamese translations are localized for role badges", () => {
    const groupMembers = vi.fields.zalo_personal.groupMembers
    expect(groupMembers.roleOwner).toBe("Chủ nhóm")
    expect(groupMembers.roleAdmin).toBe("Phó nhóm")
    expect(groupMembers.roleMember).toBe("Thành viên")
    expect(groupMembers.tabTitle).toContain("Thành viên")
  })
})
