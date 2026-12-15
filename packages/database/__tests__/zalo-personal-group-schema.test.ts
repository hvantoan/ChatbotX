import { getTableColumns, getTableName } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"
import {
  zaloPersonalGroupMemberModel,
  zaloPersonalGroupModel,
} from "../src/schema"

describe("Zalo Personal group schema", () => {
  test("drains group members before groups in workspace purge", () => {
    const memberIndex = HEAVY_WORKSPACE_TABLES.indexOf(
      "ZaloPersonalGroupMember",
    )
    const groupIndex = HEAVY_WORKSPACE_TABLES.indexOf("ZaloPersonalGroup")
    expect(memberIndex).toBeGreaterThanOrEqual(0)
    expect(groupIndex).toBeGreaterThanOrEqual(0)
    expect(memberIndex).toBeLessThan(groupIndex)
  })

  test("registers both tables with their expected columns", () => {
    expect(getTableName(zaloPersonalGroupModel)).toBe("ZaloPersonalGroup")
    expect(getTableName(zaloPersonalGroupMemberModel)).toBe(
      "ZaloPersonalGroupMember",
    )
    expect(Object.keys(getTableColumns(zaloPersonalGroupModel))).toEqual(
      expect.arrayContaining([
        "workspaceId",
        "inboxId",
        "groupId",
        "totalMember",
        "returnedCount",
        "isTruncated",
        "adminIds",
        "membershipStatus",
        "needsReconcile",
        "syncedAt",
        "lastEventAt",
        "snapshotStartedAt",
      ]),
    )
    expect(Object.keys(getTableColumns(zaloPersonalGroupMemberModel))).toEqual(
      expect.arrayContaining([
        "workspaceId",
        "inboxId",
        "groupId",
        "memberUid",
        "displayName",
        "zaloName",
        "avatar",
        "role",
        "syncedAt",
        "lastEventAt",
      ]),
    )
  })
})
