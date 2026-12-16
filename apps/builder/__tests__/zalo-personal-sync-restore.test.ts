// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

// The gateway keeps sessions in memory, so every gateway restart answers 409
// until a listener starts again — and local development never runs the restore
// cron. A user-triggered sync must therefore restore its own session and retry
// once, exactly like the worker's send path, instead of failing the click.

const findById = vi.fn()
const importFriends = vi.fn()
const importGroups = vi.fn()
const getDecryptedCredentials = vi.fn()
const listFriends = vi.fn()
const listGroups = vi.fn()
const syncAccount = vi.fn()
const getAccountStatus = vi.fn()
const startAccount = vi.fn()
const upsertSyncedGroups = vi.fn()
const lowQueueAdd = vi.fn()

vi.mock("@inboxos.io/business", () => ({
  integrationZaloPersonalService: {
    findById: (input: unknown) => findById(input),
    importFriends: (input: unknown) => importFriends(input),
    importGroups: (input: unknown) => importGroups(input),
    getDecryptedCredentials: (input: unknown) => getDecryptedCredentials(input),
  },
  zaloPersonalGroupService: {
    upsertSyncedGroups: (input: unknown) => upsertSyncedGroups(input),
  },
}))

vi.mock("@inboxos.io/worker-config", () => ({
  LOW_BULK_PRIORITY: 10,
  LowJobAction: { zaloPersonalMemberBackfill: "zaloPersonalMemberBackfill" },
  lowQueue: { add: (...args: unknown[]) => lowQueueAdd(...args) },
}))

vi.mock("@/features/integration-zalo-personal/lib/gateway", () => ({
  zaloPersonalGateway: {
    listFriends: (zaloUid: string) => listFriends(zaloUid),
    listGroups: (zaloUid: string) => listGroups(zaloUid),
    syncAccount: (zaloUid: string) => syncAccount(zaloUid),
    getAccountStatus: (zaloUid: string) => getAccountStatus(zaloUid),
    startAccount: (input: unknown) => startAccount(input),
  },
}))

vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { ZaloPersonalAPIException } = await import(
  "@inboxos.io/integration-zalo-personal"
)
type ZaloPersonalAPIError = InstanceType<typeof ZaloPersonalAPIException>
const { syncZaloPersonalChannel } = await import(
  "../src/features/integration-zalo-personal/lib/manage-zalo-personal"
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

const credentials = { imei: "imei-1", cookie: [], userAgent: "ua-1" }
const friends = [{ userId: "friend-1", displayName: "Alice" }]
const groups = [
  { groupId: "g-1", name: "Team", avatar: "http://a" },
  { groupId: "g-2", name: "Group g-2" },
]
const importedGroups = { total: 2, imported: 2, updated: 0 }

const RECONNECT_HINT = /disconnect and reconnect/i
const MISSING_SECRET = /webhook secret/i
const UPSTREAM_MESSAGE = /boom/

const notConnected = () => new ZaloPersonalAPIException("not connected", 409)

describe("syncZaloPersonalChannel session self-heal", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findById.mockResolvedValue(row)
    syncAccount.mockResolvedValue({ ok: true })
    importFriends.mockResolvedValue({ total: 1, imported: 1, updated: 0 })
    importGroups.mockResolvedValue(importedGroups)
    upsertSyncedGroups.mockResolvedValue(undefined)
    lowQueueAdd.mockResolvedValue({})
    listGroups.mockResolvedValue({ groups })
    getDecryptedCredentials.mockResolvedValue({
      zaloUid: row.zaloUid,
      proxyUrl: null,
      webhookSecret: "s".repeat(48),
      credentials,
    })
    startAccount.mockResolvedValue({ zaloUid: row.zaloUid, state: "connected" })
  })

  test("does not touch the session when the first call works", async () => {
    listFriends.mockResolvedValue({ friends })

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).resolves.toEqual({
      ok: true,
      friends: { total: 1, imported: 1, updated: 0 },
      groups: importedGroups,
      memberBackfillQueued: true,
    })

    expect(getAccountStatus).not.toHaveBeenCalled()
    expect(startAccount).not.toHaveBeenCalled()
    expect(listFriends).toHaveBeenCalledTimes(1)
  })

  test("restores an untracked session and retries once", async () => {
    listFriends.mockRejectedValueOnce(notConnected()).mockResolvedValue({
      friends,
    })
    getAccountStatus.mockResolvedValue({
      tracked: false,
      state: "disconnected",
    })

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).resolves.toEqual({
      ok: true,
      friends: { total: 1, imported: 1, updated: 0 },
      groups: importedGroups,
      memberBackfillQueued: true,
    })

    expect(getDecryptedCredentials).toHaveBeenCalledWith({
      id: "int-1",
      workspaceId: "ws-1",
    })
    expect(startAccount).toHaveBeenCalledWith({
      integrationId: "int-1",
      zaloUid: "uid-1",
      credentials,
      webhookSecret: "s".repeat(48),
    })
    expect(listFriends).toHaveBeenCalledTimes(2)
  })

  test("leaves a tracked session alone and reports the failure actionably", async () => {
    listFriends.mockRejectedValue(notConnected())
    getAccountStatus.mockResolvedValue({
      tracked: true,
      state: "error",
      lastError: "cookie expired",
    })

    const error = await syncZaloPersonalChannel({
      workspaceId: "ws-1",
      id: "int-1",
    }).catch((err: unknown) => err)

    expect(startAccount).not.toHaveBeenCalled()
    expect(listFriends).toHaveBeenCalledTimes(2)
    expect((error as ZaloPersonalAPIError).httpStatusCode).toBe(409)
    expect((error as ZaloPersonalAPIError).message).toMatch(RECONNECT_HINT)
    expect(importFriends).not.toHaveBeenCalled()
    expect(importGroups).not.toHaveBeenCalled()
  })

  test("does not start a session without a webhook secret", async () => {
    listFriends.mockRejectedValue(notConnected())
    getAccountStatus.mockResolvedValue({
      tracked: false,
      state: "disconnected",
    })
    getDecryptedCredentials.mockResolvedValue({
      zaloUid: row.zaloUid,
      proxyUrl: null,
      webhookSecret: null,
      credentials,
    })

    const error = await syncZaloPersonalChannel({
      workspaceId: "ws-1",
      id: "int-1",
    }).catch((err: unknown) => err)

    expect(startAccount).not.toHaveBeenCalled()
    expect((error as ZaloPersonalAPIError).message).toMatch(MISSING_SECRET)
  })

  test("propagates a non-409 failure without restoring anything", async () => {
    listFriends.mockRejectedValue(new ZaloPersonalAPIException("boom", 500))

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).rejects.toThrow(UPSTREAM_MESSAGE)

    expect(getAccountStatus).not.toHaveBeenCalled()
    expect(listFriends).toHaveBeenCalledTimes(1)
  })

  test("returns null when the channel is gone", async () => {
    findById.mockResolvedValue(null)

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).resolves.toBeNull()
    expect(listFriends).not.toHaveBeenCalled()
  })

  test("imports every group under the group thread sourceId, avatar included", async () => {
    listFriends.mockResolvedValue({ friends })

    await syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" })

    expect(importGroups).toHaveBeenCalledWith({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [
        { sourceId: "group:g-1", name: "Team", avatar: "http://a" },
        { sourceId: "group:g-2", name: "Group g-2" },
      ],
    })
  })

  test("a repeated sync maps every group to the same sourceId", async () => {
    listFriends.mockResolvedValue({ friends })

    await syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" })
    await syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" })

    const [first, second] = importGroups.mock.calls.map(
      ([input]) => (input as { groups: { sourceId: string }[] }).groups,
    )
    expect(first?.map((g) => g.sourceId)).toEqual(["group:g-1", "group:g-2"])
    expect(second?.map((g) => g.sourceId)).toEqual(
      first?.map((g) => g.sourceId),
    )
  })

  test("skips the group import when the gateway predates the group endpoint", async () => {
    listFriends.mockResolvedValue({ friends })
    listGroups.mockRejectedValue(new ZaloPersonalAPIException("not found", 404))

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).resolves.toEqual({
      ok: true,
      friends: { total: 1, imported: 1, updated: 0 },
      groups: importedGroups,
      memberBackfillQueued: true,
    })

    expect(importFriends).toHaveBeenCalledTimes(1)
    expect(importGroups).toHaveBeenCalledWith({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [],
    })
    expect(syncAccount).toHaveBeenCalledWith("uid-1")
  })

  test("a session that drops while listing groups is restored and retried", async () => {
    listFriends.mockResolvedValue({ friends })
    listGroups
      .mockRejectedValueOnce(notConnected())
      .mockResolvedValue({ groups })
    getAccountStatus.mockResolvedValue({
      tracked: false,
      state: "disconnected",
    })

    await syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" })

    expect(startAccount).toHaveBeenCalledTimes(1)
    expect(listGroups).toHaveBeenCalledTimes(2)
    expect(importGroups).toHaveBeenCalledWith({
      id: "int-1",
      workspaceId: "ws-1",
      groups: [
        { sourceId: "group:g-1", name: "Team", avatar: "http://a" },
        { sourceId: "group:g-2", name: "Group g-2" },
      ],
    })
  })

  test("an upstream failure while listing groups fails the sync instead of hiding groups", async () => {
    listFriends.mockResolvedValue({ friends })
    listGroups.mockRejectedValue(new ZaloPersonalAPIException("boom", 500))

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).rejects.toThrow(UPSTREAM_MESSAGE)

    expect(importFriends).not.toHaveBeenCalled()
    expect(importGroups).not.toHaveBeenCalled()
  })

  test("upserts synced groups and enqueues the member backfill without waiting for it", async () => {
    listFriends.mockResolvedValue({ friends })

    await syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" })

    expect(upsertSyncedGroups).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groups: [
        { groupId: "g-1", name: "Team", avatar: "http://a" },
        { groupId: "g-2", name: "Group g-2" },
      ],
    })
    expect(lowQueueAdd).toHaveBeenCalledWith(
      "zaloPersonalMemberBackfill",
      {
        type: "zaloPersonalMemberBackfill",
        data: { workspaceId: "ws-1", integrationId: "int-1" },
      },
      { priority: 10 },
    )
  })

  test("still completes Sync when the member backfill cannot be queued", async () => {
    listFriends.mockResolvedValue({ friends })
    lowQueueAdd.mockRejectedValue(new Error("queue unavailable"))

    await expect(
      syncZaloPersonalChannel({ workspaceId: "ws-1", id: "int-1" }),
    ).resolves.toEqual({
      ok: true,
      friends: { total: 1, imported: 1, updated: 0 },
      groups: importedGroups,
      memberBackfillQueued: false,
    })
  })
})
