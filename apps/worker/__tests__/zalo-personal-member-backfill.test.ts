// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const findById = vi.fn()
const listSyncedGroups = vi.fn()
const applyGroupSnapshot = vi.fn()
const markGroupNotFound = vi.fn()
const getGroupMembers = vi.fn()
const loggerWarn = vi.fn()

vi.mock("@inboxos.io/business", () => ({
  integrationZaloPersonalService: {
    findById: (input: unknown) => findById(input),
  },
  zaloPersonalGroupService: {
    listSyncedGroups: (input: unknown) => listSyncedGroups(input),
    applyGroupSnapshot: (input: unknown) => applyGroupSnapshot(input),
    markGroupNotFound: (input: unknown) => markGroupNotFound(input),
  },
}))

vi.mock("@inboxos.io/integration-zalo-personal", () => {
  class ZaloPersonalAPIException extends Error {
    httpStatusCode: number
    constructor(message: string, status = 500) {
      super(message)
      this.httpStatusCode = status
    }
  }
  return {
    ZaloPersonalAPIException,
    gatewayClient: {
      getGroupMembers: (...args: unknown[]) => getGroupMembers(...args),
    },
  }
})

vi.mock("../src/lib/logger", () => ({
  logger: { warn: (...args: unknown[]) => loggerWarn(...args) },
}))

const { ZaloPersonalAPIException } = await import(
  "@inboxos.io/integration-zalo-personal"
)
const { backfillZaloPersonalGroupMembers } = await import(
  "../src/integration/handlers/zalo-personal-member-backfill"
)

const snapshot = {
  group: {
    groupId: "g-1",
    name: "Team",
    totalMember: 1,
    returnedCount: 1,
    isTruncated: false,
    adminIds: [],
  },
  members: [
    {
      uid: "u-1",
      displayName: "Alice",
      zaloName: "Alice",
      role: "member" as const,
    },
  ],
}

describe("backfillZaloPersonalGroupMembers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findById.mockResolvedValue({
      id: "int-1",
      workspaceId: "ws-1",
      zaloUid: "uid-1",
      inboxId: "inbox-1",
    })
    listSyncedGroups.mockResolvedValue([
      { groupId: "g-1", membershipStatus: "active" },
      { groupId: "g-2", membershipStatus: "left" },
    ])
    applyGroupSnapshot.mockResolvedValue(undefined)
    markGroupNotFound.mockResolvedValue(undefined)
    getGroupMembers.mockResolvedValue(snapshot)
  })

  test("snapshots active groups with background priority and skips left groups", async () => {
    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(getGroupMembers).toHaveBeenCalledTimes(1)
    expect(getGroupMembers).toHaveBeenCalledWith("uid-1", "g-1", {
      priority: "background",
    })
    expect(applyGroupSnapshot).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      snapshot,
      snapshotStartedAt: expect.any(Date),
    })
  })

  test("marks a group not_found on 404 and continues with the next group", async () => {
    listSyncedGroups.mockResolvedValue([
      { groupId: "g-404", membershipStatus: "active" },
      { groupId: "g-2", membershipStatus: "active" },
    ])
    getGroupMembers
      .mockRejectedValueOnce(new ZaloPersonalAPIException("not found", 404))
      .mockResolvedValueOnce(snapshot)

    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(markGroupNotFound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-404",
    })
    expect(getGroupMembers).toHaveBeenCalledTimes(2)
    expect(applyGroupSnapshot).toHaveBeenCalledTimes(1)
  })

  test("pauses remaining groups on 429 or session disconnect", async () => {
    listSyncedGroups.mockResolvedValue([
      { groupId: "g-1", membershipStatus: "active" },
      { groupId: "g-2", membershipStatus: "active" },
    ])
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("rate limited", 429),
    )

    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(getGroupMembers).toHaveBeenCalledTimes(1)
    expect(applyGroupSnapshot).not.toHaveBeenCalled()
    expect(loggerWarn).toHaveBeenCalled()
  })

  test("does nothing when the integration no longer exists", async () => {
    findById.mockResolvedValue(null)

    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(listSyncedGroups).not.toHaveBeenCalled()
    expect(getGroupMembers).not.toHaveBeenCalled()
  })
})
