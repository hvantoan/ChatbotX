// @vitest-environment node
import { describe, expect, test } from "vitest"
import en from "../messages/en.json"
import vi from "../messages/vi.json"
import {
  buildAllowedGroupOptions,
  buildGroupReplyConfigPayload,
  GROUP_REPLY_MODE_LABEL_KEYS,
  isGroupReplyMode,
  resolveGroupReplyModeLabelKey,
  resolveUnknownGroupIds,
} from "../src/features/integration-zalo-personal/lib/group-allowlist"

describe("Zalo Personal group allowlist helpers", () => {
  const groups = [
    {
      groupId: "g-1",
      name: "Team",
      totalMember: 12,
      membershipStatus: "active" as const,
    },
    {
      groupId: "g-2",
      name: "Family",
      totalMember: 0,
      membershipStatus: "active" as const,
    },
    {
      groupId: "g-left",
      name: "Left group",
      totalMember: 5,
      membershipStatus: "left" as const,
    },
    {
      groupId: "g-gone",
      name: "Not found group",
      totalMember: 3,
      membershipStatus: "not_found" as const,
    },
  ]

  test("builds options only for active groups with group name, raw groupId and member count", () => {
    expect(buildAllowedGroupOptions(groups)).toEqual([
      { label: "Team · 12 · g-1", value: "g-1" },
      { label: "Family · g-2", value: "g-2" },
    ])
  })

  test("keeps unknown, left and not_found group ids as warnings without dropping them", () => {
    expect(
      resolveUnknownGroupIds(["g-1", "g-left", "g-gone", "g-old"], groups),
    ).toEqual(["g-left", "g-gone", "g-old"])
  })

  test("round-trips allowlist config with raw group ids only for allowlist mode", () => {
    const payload = buildGroupReplyConfigPayload("allowlist", ["g-1", "g-old"])
    expect(payload).toEqual({
      mode: "allowlist",
      allowedGroupIds: ["g-1", "g-old"],
    })

    expect(buildGroupReplyConfigPayload("mentions", ["g-1"])).toEqual({
      mode: "mentions",
    })
    expect(buildGroupReplyConfigPayload("all", [])).toEqual({ mode: "all" })
    expect(buildGroupReplyConfigPayload("disabled", [])).toEqual({
      mode: "disabled",
    })
  })

  test("guards group reply mode values and resolves translated keys in en/vi", () => {
    expect(isGroupReplyMode("all")).toBe(true)
    expect(isGroupReplyMode("mentions")).toBe(true)
    expect(isGroupReplyMode("allowlist")).toBe(true)
    expect(isGroupReplyMode("disabled")).toBe(true)
    expect(isGroupReplyMode("unknown")).toBe(false)
    expect(isGroupReplyMode(null)).toBe(false)
    expect(isGroupReplyMode(undefined)).toBe(false)

    expect(resolveGroupReplyModeLabelKey("disabled")).toBe(
      "fields.zalo_personal.groupReplyModeDisabled",
    )
    expect(resolveGroupReplyModeLabelKey("unknown")).toBe(
      "fields.zalo_personal.groupReplyModeAll",
    )
    expect(resolveGroupReplyModeLabelKey(null)).toBe(
      "fields.zalo_personal.groupReplyModeAll",
    )

    for (const fullKey of Object.values(GROUP_REPLY_MODE_LABEL_KEYS)) {
      const leaf = fullKey.split(".").at(-1) as string
      expect(
        en.fields.zalo_personal[leaf as keyof typeof en.fields.zalo_personal],
      ).toBeTruthy()
      expect(
        vi.fields.zalo_personal[leaf as keyof typeof vi.fields.zalo_personal],
      ).toBeTruthy()
    }
  })
})
