// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  buildAllowedGroupOptions,
  buildGroupReplyConfigPayload,
  resolveUnknownGroupIds,
} from "../src/features/integration-zalo-personal/lib/group-allowlist"

describe("Zalo Personal group allowlist helpers", () => {
  const groups = [
    { groupId: "g-1", name: "Team", totalMember: 12 },
    { groupId: "g-2", name: "Family", totalMember: 0 },
  ]

  test("builds options with group name, raw groupId and member count when available", () => {
    expect(buildAllowedGroupOptions(groups)).toEqual([
      { label: "Team · 12 · g-1", value: "g-1" },
      { label: "Family · g-2", value: "g-2" },
    ])
  })

  test("keeps unknown or left group ids as warnings without dropping them", () => {
    expect(resolveUnknownGroupIds(["g-1", "g-old"], groups)).toEqual(["g-old"])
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
})
