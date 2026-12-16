// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const findById = vi.fn()
const listSyncedGroups = vi.fn()
const applyGroupSnapshot = vi.fn()
const markGroupNotFound = vi.fn()
const getGroupMembers = vi.fn()
const loggerWarn = vi.fn()
const lowQueueAdd = vi.fn()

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
    retryAfterSeconds?: number
    refreshCooldownUntil?: string
    constructor(
      message: string,
      status = 500,
      meta?: { retryAfterSeconds?: number; refreshCooldownUntil?: string },
    ) {
      super(message)
      this.httpStatusCode = status
      this.retryAfterSeconds = meta?.retryAfterSeconds
      this.refreshCooldownUntil = meta?.refreshCooldownUntil
    }
  }
  return {
    ZaloPersonalAPIException,
    gatewayClient: {
      getGroupMembers: (...args: unknown[]) => getGroupMembers(...args),
    },
  }
})

vi.mock("@inboxos.io/worker-config", () => ({
  LOW_BULK_PRIORITY: 10,
  LowJobAction: { zaloPersonalMemberBackfill: "zaloPersonalMemberBackfill" },
  lowQueue: { add: (...args: unknown[]) => lowQueueAdd(...args) },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    warn: (...args: unknown[]) => loggerWarn(...args),
    error: vi.fn(),
  },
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
      { groupId: "g-1", membershipStatus: "active", syncedAt: null },
      { groupId: "g-2", membershipStatus: "left", syncedAt: null },
    ])
    applyGroupSnapshot.mockResolvedValue(undefined)
    lowQueueAdd.mockResolvedValue({})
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
      { groupId: "g-404", membershipStatus: "active", syncedAt: null },
      { groupId: "g-2", membershipStatus: "active", syncedAt: null },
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
      snapshotStartedAt: expect.any(Date),
    })
    expect(getGroupMembers).toHaveBeenCalledTimes(2)
    expect(applyGroupSnapshot).toHaveBeenCalledTimes(1)
  })

  test("pauses remaining groups on 429 or session disconnect", async () => {
    listSyncedGroups.mockResolvedValue([
      { groupId: "g-1", membershipStatus: "active", syncedAt: null },
      { groupId: "g-2", membershipStatus: "active", syncedAt: null },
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
    expect(lowQueueAdd).toHaveBeenCalledWith(
      "zaloPersonalMemberBackfill",
      {
        type: "zaloPersonalMemberBackfill",
        data: { workspaceId: "ws-1", integrationId: "int-1" },
      },
      { delay: 60_000, priority: 10 },
    )
  })

  test("skips groups that already have a stored snapshot", async () => {
    listSyncedGroups.mockResolvedValue([
      {
        groupId: "g-done",
        membershipStatus: "active",
        syncedAt: new Date(),
      },
      { groupId: "g-new", membershipStatus: "active", syncedAt: null },
    ])

    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(getGroupMembers).toHaveBeenCalledTimes(1)
    expect(getGroupMembers).toHaveBeenCalledWith("uid-1", "g-new", {
      priority: "background",
    })
    expect(applyGroupSnapshot).toHaveBeenCalledTimes(1)
  })

  test("defers the unfinished group on budget exhaustion and resumes without redoing completed ones", async () => {
    const pending = [
      { groupId: "g-1", membershipStatus: "active", syncedAt: null },
      { groupId: "g-2", membershipStatus: "active", syncedAt: null },
    ]
    listSyncedGroups.mockImplementation(async () => pending)
    getGroupMembers
      .mockResolvedValueOnce({
        ...snapshot,
        group: { ...snapshot.group, groupId: "g-1" },
      })
      .mockRejectedValueOnce(
        new ZaloPersonalAPIException("budget exhausted", 429, {
          retryAfterSeconds: 30,
        }),
      )
      .mockResolvedValueOnce({
        ...snapshot,
        group: { ...snapshot.group, groupId: "g-2" },
      })

    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(applyGroupSnapshot).toHaveBeenCalledTimes(1)
    expect(lowQueueAdd).toHaveBeenCalledWith(
      "zaloPersonalMemberBackfill",
      {
        type: "zaloPersonalMemberBackfill",
        data: { workspaceId: "ws-1", integrationId: "int-1" },
      },
      { delay: 30_000, priority: 10 },
    )

    pending[0] = {
      ...pending[0],
      syncedAt: new Date(),
    } as (typeof pending)[number]
    await backfillZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(getGroupMembers.mock.calls.map((call) => call[1])).toEqual([
      "g-1",
      "g-2",
      "g-2",
    ])
    expect(applyGroupSnapshot).toHaveBeenCalledTimes(2)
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
