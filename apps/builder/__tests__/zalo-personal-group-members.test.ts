// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const NOT_CONNECTED_PATTERN = /not connected/i

const findById = vi.fn()
const findByInboxId = vi.fn()
const getGroupWithMembers = vi.fn()
const applyGroupSnapshot = vi.fn()
const markGroupNotFound = vi.fn()
const listSyncedGroups = vi.fn()
const getGroupMembers = vi.fn()

vi.mock("@inboxos.io/business", () => ({
  integrationZaloPersonalService: {
    findById: (input: unknown) => findById(input),
    findByInboxId: (input: unknown) => findByInboxId(input),
  },
  zaloPersonalGroupService: {
    getGroupWithMembers: (input: unknown) => getGroupWithMembers(input),
    applyGroupSnapshot: (input: unknown) => applyGroupSnapshot(input),
    markGroupNotFound: (input: unknown) => markGroupNotFound(input),
    listSyncedGroups: (input: unknown) => listSyncedGroups(input),
  },
}))

vi.mock("@/features/integration-zalo-personal/lib/gateway", () => ({
  zaloPersonalGateway: {
    getGroupMembers: (...args: unknown[]) => getGroupMembers(...args),
  },
}))

vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { ZaloPersonalAPIException } = await import(
  "@inboxos.io/integration-zalo-personal"
)
const {
  getZaloPersonalGroupMembers,
  getZaloPersonalGroupMembersByInbox,
  refreshZaloPersonalGroupMembers,
  refreshZaloPersonalGroupMembersByInbox,
  listZaloPersonalSyncedGroups,
} = await import(
  "../src/features/integration-zalo-personal/lib/zalo-personal-group-members"
)

const row = {
  id: "int-1",
  workspaceId: "ws-1",
  zaloUid: "uid-1",
  name: "Zalo Personal",
  avatar: null,
  proxyUrl: null,
  groupReplyConfig: { mode: "all" },
  inboxId: "inbox-1",
  createdAt: new Date(0),
}

const snapshot = {
  group: {
    groupId: "g-1",
    name: "Team",
    avatar: "http://group/a",
    totalMember: 2,
    returnedCount: 2,
    isTruncated: false,
    creatorId: "u-1",
    adminIds: ["u-1"],
  },
  members: [
    {
      uid: "u-1",
      displayName: "Alice",
      zaloName: "Alice Nguyen",
      avatar: "http://a",
      role: "owner" as const,
    },
    {
      uid: "u-2",
      displayName: "Bob",
      zaloName: "Bob Tran",
      role: "member" as const,
    },
  ],
}

const dbData = (overrides?: {
  syncedAt?: Date | null
  membershipStatus?: "active" | "left" | "not_found"
  groupId?: string
}) => {
  const syncedAt =
    overrides && "syncedAt" in overrides
      ? (overrides.syncedAt ?? null)
      : new Date()
  const groupId = overrides?.groupId ?? "g-1"
  return {
    group: {
      id: "zg-1",
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId,
      name: "Team",
      avatar: "http://group/a",
      totalMember: 2,
      returnedCount: 2,
      isTruncated: false,
      creatorId: "u-1",
      adminIds: ["u-1"],
      membershipStatus: overrides?.membershipStatus ?? ("active" as const),
      needsReconcile: false,
      syncedAt,
      lastEventAt: null,
      snapshotStartedAt: null,
      metadataEventAt: null,
    },
    members: snapshot.members.map((member) => ({
      uid: member.uid,
      displayName: member.displayName,
      zaloName: member.zaloName,
      avatar: member.avatar ?? null,
      role: member.role,
      syncedAt,
    })),
  }
}

const makeRow = (overrides?: { zaloUid?: string }) => ({
  ...row,
  zaloUid: overrides?.zaloUid ?? "uid-1",
})

describe("getZaloPersonalGroupMembers (DB-only read)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findById.mockResolvedValue(row)
    getGroupWithMembers.mockResolvedValue(dbData())
    applyGroupSnapshot.mockResolvedValue(undefined)
    markGroupNotFound.mockResolvedValue(undefined)
  })

  test("reads an existing snapshot from the database without calling the gateway", async () => {
    const result = await getZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-db-only",
    })

    expect(getGroupMembers).not.toHaveBeenCalled()
    expect(applyGroupSnapshot).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      isStale: false,
      membershipStatus: "active",
      group: { groupId: "g-1", name: "Team", adminIds: ["u-1"] },
    })
    expect(result?.members).toHaveLength(2)
  })

  test("marks a snapshot older than 24 hours as stale", async () => {
    getGroupWithMembers.mockResolvedValue(
      dbData({ syncedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }),
    )

    const result = await getZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-stale",
    })

    expect(result?.isStale).toBe(true)
    expect(getGroupMembers).not.toHaveBeenCalled()
  })

  test("returns null for a foreign or unknown channel without calling the gateway", async () => {
    findById.mockResolvedValue(null)

    await expect(
      getZaloPersonalGroupMembers({
        workspaceId: "ws-other",
        integrationId: "int-1",
        groupId: "g-1",
      }),
    ).resolves.toBeNull()
    expect(getGroupMembers).not.toHaveBeenCalled()
    expect(getGroupWithMembers).not.toHaveBeenCalled()
  })

  test("returns stored clear state for a synced group whose roster was never snapshotted without mutating", async () => {
    getGroupWithMembers.mockResolvedValue({
      ...dbData({ syncedAt: null, groupId: "g-unsynced" }),
      members: [],
    })

    const result = await getZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-unsynced",
    })

    expect(result).toMatchObject({
      syncedAt: null,
      isStale: true,
      membershipStatus: "active",
      members: [],
    })
    expect(getGroupMembers).not.toHaveBeenCalled()
    expect(applyGroupSnapshot).not.toHaveBeenCalled()
  })

  test("returns null when the group has no stored row and never calls the gateway", async () => {
    getGroupWithMembers.mockResolvedValue(null)

    await expect(
      getZaloPersonalGroupMembers({
        workspaceId: "ws-1",
        integrationId: "int-1",
        groupId: "g-missing",
      }),
    ).resolves.toBeNull()
    expect(getGroupMembers).not.toHaveBeenCalled()
    expect(applyGroupSnapshot).not.toHaveBeenCalled()
  })

  test("uses the inbox lookup and stays DB-only", async () => {
    findByInboxId.mockResolvedValue(row)

    const result = await getZaloPersonalGroupMembersByInbox({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-by-inbox",
    })

    expect(findByInboxId).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "ws-1",
    })
    expect(result?.members).toHaveLength(2)
    expect(getGroupMembers).not.toHaveBeenCalled()
    expect(applyGroupSnapshot).not.toHaveBeenCalled()
  })
})

describe("refreshZaloPersonalGroupMembers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findById.mockResolvedValue(row)
    findByInboxId.mockResolvedValue(row)
    getGroupWithMembers.mockResolvedValue(dbData())
    applyGroupSnapshot.mockResolvedValue(undefined)
    markGroupNotFound.mockResolvedValue(undefined)
  })

  test("fetches and stores a snapshot for an on-demand first load", async () => {
    getGroupWithMembers
      .mockResolvedValueOnce(dbData({ syncedAt: null, groupId: "g-fresh" }))
      .mockResolvedValueOnce(dbData({ groupId: "g-fresh" }))
    getGroupMembers.mockResolvedValue({
      ...snapshot,
      group: { ...snapshot.group, groupId: "g-fresh" },
    })

    const result = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-fresh",
    })

    expect(getGroupMembers).toHaveBeenCalledWith("uid-1", "g-fresh", {
      refresh: true,
      priority: "interactive",
    })
    expect(applyGroupSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        snapshotStartedAt: expect.any(Date),
        syncedAt: expect.any(Date),
      }),
    )
    expect(result).toMatchObject({
      membershipStatus: "active",
      isStale: false,
    })
  })

  test("refreshes via the inbox lookup for the UI action path", async () => {
    getGroupWithMembers
      .mockResolvedValueOnce(dbData({ syncedAt: null, groupId: "g-inbox" }))
      .mockResolvedValueOnce(dbData({ groupId: "g-inbox" }))
    getGroupMembers.mockResolvedValue({
      ...snapshot,
      group: { ...snapshot.group, groupId: "g-inbox" },
    })

    const result = await refreshZaloPersonalGroupMembersByInbox({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-inbox",
    })

    expect(findByInboxId).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      workspaceId: "ws-1",
    })
    expect(applyGroupSnapshot).toHaveBeenCalledTimes(1)
    expect(result?.isStale).toBe(false)
  })

  test("honours the refresh cooldown and returns stored data with a retry hint", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-cooldown" }))
    getGroupWithMembers.mockResolvedValue(dbData({ groupId: "g-cooldown" }))
    getGroupMembers.mockResolvedValue({
      ...snapshot,
      group: { ...snapshot.group, groupId: "g-cooldown" },
    })

    const first = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-cooldown",
    })
    expect(first?.refreshCooldownUntil).toBeInstanceOf(Date)
    expect(getGroupMembers).toHaveBeenCalledTimes(1)

    const second = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-cooldown",
    })

    expect(getGroupMembers).toHaveBeenCalledTimes(1)
    expect(second?.staleReason).toBe("rate_limited")
    expect(second?.refreshCooldownUntil).toBeInstanceOf(Date)
  })

  test("returns stored data with session_disconnected when the session is down", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-409" }))
    getGroupWithMembers.mockResolvedValue(dbData({ groupId: "g-409" }))
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("not connected", 409),
    )

    const result = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-409",
    })

    expect(result).toMatchObject({
      staleReason: "session_disconnected",
      membershipStatus: "active",
    })
    expect(result?.members).toHaveLength(2)
  })

  test("throws a clean 409 when no snapshot exists and the session is down", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-409-empty" }))
    getGroupWithMembers.mockResolvedValue(
      dbData({ syncedAt: null, groupId: "g-409-empty" }),
    )
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("not connected", 409),
    )

    const error = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-409-empty",
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ZaloPersonalAPIException)
    expect(
      (error as InstanceType<typeof ZaloPersonalAPIException>).httpStatusCode,
    ).toBe(409)
    expect((error as Error).message).toMatch(NOT_CONNECTED_PATTERN)
  })

  test("maps a gateway 404 to membershipStatus not_found for a known group", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-404" }))
    getGroupWithMembers
      .mockResolvedValueOnce(dbData({ groupId: "g-404" }))
      .mockResolvedValueOnce(
        dbData({ groupId: "g-404", membershipStatus: "not_found" }),
      )
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("not found", 404),
    )

    const result = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-404",
    })

    expect(markGroupNotFound).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-404",
      snapshotStartedAt: expect.any(Date),
    })
    expect(result?.membershipStatus).toBe("not_found")
  })

  test("throws 404 when the group is unknown and has no stored row", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-404-unknown" }))
    getGroupWithMembers.mockResolvedValue(null)
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("not found", 404),
    )

    const error = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-404-unknown",
    }).catch((err: unknown) => err)

    expect(
      (error as InstanceType<typeof ZaloPersonalAPIException>).httpStatusCode,
    ).toBe(404)
    expect(markGroupNotFound).not.toHaveBeenCalled()
  })

  test("returns stored data with rate_limited when the gateway answers 429", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-429" }))
    getGroupWithMembers.mockResolvedValue(dbData({ groupId: "g-429" }))
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("cooldown", 429, {
        retryAfterSeconds: 30,
        refreshCooldownUntil: new Date(Date.now() + 30_000).toISOString(),
      }),
    )

    const result = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-429",
    })

    expect(result).toMatchObject({
      staleReason: "rate_limited",
      membershipStatus: "active",
    })
    expect(result?.refreshCooldownUntil).toBeInstanceOf(Date)
  })

  test("throws 429 when rate limited and no snapshot exists", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-429-empty" }))
    getGroupWithMembers.mockResolvedValue(null)
    getGroupMembers.mockRejectedValue(
      new ZaloPersonalAPIException("rate limited", 429, {
        retryAfterSeconds: 30,
      }),
    )

    const error = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-429-empty",
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ZaloPersonalAPIException)
    expect(
      (error as InstanceType<typeof ZaloPersonalAPIException>).httpStatusCode,
    ).toBe(429)
  })

  test("falls back to stored data with upstream_error on a gateway failure", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-500" }))
    getGroupWithMembers.mockResolvedValue(dbData({ groupId: "g-500" }))
    getGroupMembers.mockRejectedValue(new ZaloPersonalAPIException("boom", 500))

    const result = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-500",
    })

    expect(result?.staleReason).toBe("upstream_error")
  })

  test("throws a friendly 503 when upstream fails and no snapshot exists", async () => {
    findById.mockResolvedValue(makeRow({ zaloUid: "uid-500-empty" }))
    getGroupWithMembers.mockResolvedValue(null)
    getGroupMembers.mockRejectedValue(new ZaloPersonalAPIException("boom", 500))

    const error = await refreshZaloPersonalGroupMembers({
      workspaceId: "ws-1",
      integrationId: "int-1",
      groupId: "g-500-empty",
    }).catch((err: unknown) => err)

    expect(
      (error as InstanceType<typeof ZaloPersonalAPIException>).httpStatusCode,
    ).toBe(503)
  })
})

describe("listZaloPersonalSyncedGroups", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findById.mockResolvedValue(row)
  })

  test("maps stored groups for the allowlist picker without calling the gateway", async () => {
    listSyncedGroups.mockResolvedValue([
      {
        groupId: "g-1",
        name: "Team",
        avatar: "http://a",
        totalMember: 10,
        returnedCount: 10,
        isTruncated: false,
        syncedAt: new Date(0),
        membershipStatus: "active",
      },
    ])

    const result = await listZaloPersonalSyncedGroups({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(listSyncedGroups).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    expect(result).toEqual([
      {
        groupId: "g-1",
        name: "Team",
        avatar: "http://a",
        totalMember: 10,
        returnedCount: 10,
        isTruncated: false,
        syncedAt: new Date(0),
        membershipStatus: "active",
      },
    ])
  })

  test("returns null for a channel outside the workspace", async () => {
    findById.mockResolvedValue(null)

    await expect(
      listZaloPersonalSyncedGroups({
        workspaceId: "ws-other",
        integrationId: "int-1",
      }),
    ).resolves.toBeNull()
    expect(listSyncedGroups).not.toHaveBeenCalled()
  })
})
