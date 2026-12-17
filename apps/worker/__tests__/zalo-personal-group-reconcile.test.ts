// @vitest-environment node
import type { ZaloPersonalGroupRow } from "@inboxos.io/business"
import { describe, expect, test } from "vitest"
import { selectZaloPersonalGroupsForReconcile } from "../src/integration/handlers/zalo-personal-member-backfill"

const STALE_BEFORE = Date.parse("2026-12-15T00:00:00.000Z")

const groupRow = (
  overrides: Partial<ZaloPersonalGroupRow> & { groupId: string },
): ZaloPersonalGroupRow => ({
  id: `id-${overrides.groupId}`,
  workspaceId: "w-1",
  inboxId: "i-1",
  name: null,
  avatar: null,
  totalMember: 3,
  returnedCount: 3,
  isTruncated: false,
  creatorId: null,
  adminIds: [],
  membershipStatus: "active",
  needsReconcile: false,
  syncedAt: new Date("2026-12-16T00:00:00.000Z"),
  lastEventAt: null,
  snapshotStartedAt: null,
  metadataEventAt: null,
  ...overrides,
})

const ids = (rows: ZaloPersonalGroupRow[]) => rows.map((row) => row.groupId)

describe("selectZaloPersonalGroupsForReconcile", () => {
  test("never reconciles a group the account left or that vanished", () => {
    const rows = [
      groupRow({ groupId: "g-left", membershipStatus: "left" }),
      groupRow({ groupId: "g-missing", membershipStatus: "not_found" }),
      groupRow({ groupId: "g-active" }),
    ]

    expect(
      ids(
        selectZaloPersonalGroupsForReconcile(rows, {
          reason: "reconnect",
          staleBefore: STALE_BEFORE,
        }),
      ),
    ).toEqual(["g-active"])
  })

  test("reconnect picks every active group, stale or not", () => {
    const rows = [
      groupRow({ groupId: "g-fresh" }),
      groupRow({ groupId: "g-stale", syncedAt: new Date(0) }),
    ]

    expect(
      ids(
        selectZaloPersonalGroupsForReconcile(rows, {
          reason: "reconnect",
          staleBefore: STALE_BEFORE,
        }),
      ),
    ).toEqual(["g-fresh", "g-stale"])
  })

  test("needs_reconcile picks only the flagged groups", () => {
    const rows = [
      groupRow({ groupId: "g-flagged", needsReconcile: true }),
      groupRow({ groupId: "g-clean", syncedAt: new Date(0) }),
    ]

    expect(
      ids(
        selectZaloPersonalGroupsForReconcile(rows, {
          reason: "needs_reconcile",
          staleBefore: STALE_BEFORE,
        }),
      ),
    ).toEqual(["g-flagged"])
  })

  test("the sweep picks stale or flagged groups and skips fresh ones", () => {
    const rows = [
      groupRow({ groupId: "g-fresh" }),
      groupRow({ groupId: "g-stale", syncedAt: new Date(0) }),
      groupRow({ groupId: "g-never", syncedAt: null }),
      groupRow({ groupId: "g-flagged", needsReconcile: true }),
    ]

    expect(
      ids(
        selectZaloPersonalGroupsForReconcile(rows, {
          reason: "sweep",
          staleBefore: STALE_BEFORE,
        }),
      ),
    ).toEqual(["g-stale", "g-never", "g-flagged"])
  })

  test("groupIds scopes the run to one group", () => {
    const rows = [
      groupRow({ groupId: "g-1", needsReconcile: true }),
      groupRow({ groupId: "g-2", needsReconcile: true }),
    ]

    expect(
      ids(
        selectZaloPersonalGroupsForReconcile(rows, {
          reason: "needs_reconcile",
          groupIds: ["g-2"],
          staleBefore: STALE_BEFORE,
        }),
      ),
    ).toEqual(["g-2"])
  })
})
