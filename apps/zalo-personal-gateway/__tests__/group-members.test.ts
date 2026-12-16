import { afterEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getGroupInfo: vi.fn(),
  getGroupMembersInfo: vi.fn(),
}))

vi.mock("zca-js", () => {
  class MockListener {
    on() {
      /** Suite này không bắn sự kiện listener. */
    }
    start() {
      /** Không mở socket thật. */
    }
    stop() {
      /** Không có gì để dừng. */
    }
    requestOldMessages() {
      /** Không cần đồng bộ lịch sử ban đầu. */
    }
  }
  const api = {
    listener: new MockListener(),
    getOwnId: () => "own-uid",
    getGroupInfo: mocks.getGroupInfo,
    getGroupMembersInfo: mocks.getGroupMembersInfo,
  }
  class Zalo {
    login(_credentials: unknown) {
      return Promise.resolve(api)
    }
  }
  return {
    Zalo,
    ThreadType: { User: 0, Group: 1 },
    CloseReason: { DuplicateConnection: 1, KickConnection: 2 },
  }
})

import { RedisListenerLock } from "../src/lock"
import {
  GroupNotFoundError,
  MemberRateLimitedError,
  RefreshCooldownError,
  SessionNotConnectedError,
  ZaloSessionManager,
} from "../src/session-manager"

const buildManager = (options?: {
  memberCallsPerMinute?: number
  memberRefreshCooldownMs?: number
  memberRateWindowMs?: number
}) => {
  const lock = new RedisListenerLock(
    {
      set: vi.fn().mockResolvedValue("OK"),
      eval: vi.fn().mockResolvedValue(1),
    } as never,
    30_000,
  )
  return new ZaloSessionManager(lock, { maxAccounts: 5, ...options })
}

const startInput = {
  integrationId: "int-1",
  zaloUid: "uid-1",
  credentials: { imei: "imei-1", cookie: [], userAgent: "ua" },
  webhookUrl: "http://localhost:1/webhook",
}

const groupInfo = (memberIds: string[], extra?: Record<string, unknown>) => ({
  gridInfoMap: {
    "g-1": {
      groupId: "g-1",
      name: "Team",
      memberIds,
      totalMember: memberIds.length,
      creatorId: "u-1",
      adminIds: [],
      ...extra,
    },
  },
})

const profiles = (ids: string[]) => ({
  profiles: Object.fromEntries(
    ids.map((id) => [
      id,
      {
        id,
        displayName: `Display ${id}`,
        zaloName: `Zalo ${id}`,
        avatar: "http://a",
      },
    ]),
  ),
  unchangeds_profile: [],
})

describe("ZaloSessionManager.listGroupMembers", () => {
  let manager: ZaloSessionManager | null = null

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    mocks.getGroupInfo.mockReset()
    mocks.getGroupMembersInfo.mockReset()
  })

  test("returns group metadata and members with roles, avatars and sorted order", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-member-b", "u-admin", "u-owner", "u-member-a"], {
        name: "Team Alpha",
        avt: "http://group/avatar.jpg",
        creatorId: "u-owner",
        adminIds: ["u-admin"],
        totalMember: 4,
      }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue({
      profiles: {
        "u-member-b": {
          id: "u-member-b",
          displayName: "Bình",
          zaloName: "Tran Van Binh",
          avatar: "http://a/b",
        },
        "u-admin": {
          id: "u-admin",
          displayName: "An",
          zaloName: "Admin An",
          avatar: "http://a/admin",
        },
        "u-owner": {
          id: "u-owner",
          displayName: "Zed",
          zaloName: "Owner Zed",
          avatar: "http://a/owner",
        },
        "u-member-a": {
          id: "u-member-a",
          displayName: "Ánh",
          zaloName: "Member Anh",
          avatar: "http://a/amember",
        },
      },
      unchangeds_profile: [],
    })

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupInfo).toHaveBeenCalledWith(["g-1"])
    expect(snapshot.group).toEqual({
      groupId: "g-1",
      name: "Team Alpha",
      avatar: "http://group/avatar.jpg",
      totalMember: 4,
      returnedCount: 4,
      isTruncated: false,
      creatorId: "u-owner",
      adminIds: ["u-admin"],
    })
    expect(snapshot.members.map((member) => [member.uid, member.role])).toEqual(
      [
        ["u-owner", "owner"],
        ["u-admin", "admin"],
        ["u-member-a", "member"],
        ["u-member-b", "member"],
      ],
    )
    expect(snapshot.members[0]).toEqual({
      uid: "u-owner",
      displayName: "Zed",
      zaloName: "Owner Zed",
      avatar: "http://a/owner",
      role: "owner",
    })
  })

  test("resolves a large group in batches of 20 unique member ids", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    const ids = Array.from(
      { length: 25 },
      (_, i) => `u-${String(i + 1).padStart(2, "0")}`,
    )
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo([...ids, ids[0]], { creatorId: ids[0], totalMember: 25 }),
    )
    mocks.getGroupMembersInfo.mockImplementation(async (chunk: string[]) =>
      profiles(chunk),
    )

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledTimes(2)
    expect(mocks.getGroupMembersInfo).toHaveBeenNthCalledWith(
      1,
      ids.slice(0, 20),
    )
    expect(mocks.getGroupMembersInfo).toHaveBeenNthCalledWith(2, ids.slice(20))
    expect(snapshot.members).toHaveLength(25)
    expect(snapshot.group.returnedCount).toBe(25)
  })

  test("resolves profiles keyed by Zalo's versioned member id", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1"]))
    mocks.getGroupMembersInfo.mockResolvedValue({
      profiles: {
        "u-1_0": {
          id: "u-1",
          displayName: "Display u-1",
          zaloName: "Zalo u-1",
          avatar: "http://a",
        },
      },
      unchangeds_profile: [],
    })

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(snapshot.members).toEqual([
      {
        uid: "u-1",
        displayName: "Display u-1",
        zaloName: "Zalo u-1",
        avatar: "http://a",
        role: "owner",
      },
    ])
  })

  test("falls back through profile display name, zalo name, inline names and uid", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-1", "u-2", "u-3", "u-4"], {
        creatorId: "someone-else",
        currentMems: [
          {
            id: "u-3",
            dName: "Binh",
            zaloName: "Tran Van Binh",
            avatar: "http://inline/3",
          },
          { id: "u-4", dName: "", zaloName: "Chi Zalo" },
        ],
      }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue({
      profiles: {
        "u-1": {
          id: "u-1",
          displayName: "",
          zaloName: "Zalo One",
          avatar: "",
        },
        "u-2": {
          id: "u-2",
          displayName: "Display Two",
          zaloName: "Zalo Two",
          avatar: "http://profile/2",
        },
      },
      unchangeds_profile: [],
    })

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")
    const byUid = new Map(
      snapshot.members.map((member) => [member.uid, member]),
    )

    expect(byUid.get("u-1")).toMatchObject({
      displayName: "Zalo One",
      zaloName: "Zalo One",
    })
    expect(byUid.get("u-1")?.avatar).toBeUndefined()
    expect(byUid.get("u-2")).toMatchObject({
      displayName: "Display Two",
      avatar: "http://profile/2",
    })
    expect(byUid.get("u-3")).toMatchObject({
      displayName: "Binh",
      zaloName: "Tran Van Binh",
      avatar: "http://inline/3",
    })
    expect(byUid.get("u-4")).toMatchObject({
      displayName: "Chi Zalo",
      zaloName: "Chi Zalo",
    })
  })

  test("falls back to the uid when Zalo returns no profile for a member", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1", "u-2"]))
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1"]))

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(snapshot.members.find((m) => m.uid === "u-2")).toMatchObject({
      displayName: "u-2",
      zaloName: "u-2",
    })
  })

  test("uses inline profiles when the id list comes back empty", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo([], {
        totalMember: 2,
        currentMems: [{ id: "u-9" }, { id: "u-10" }],
      }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-9", "u-10"]))

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-9", "u-10"])
    expect(snapshot.members.map((m) => m.uid).sort()).toEqual(["u-10", "u-9"])
  })

  test("builds the roster from memVerList when the other id sources are empty", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo([], {
        totalMember: 2,
        currentMems: [],
        memVerList: ["u-1_0", "u-2_3"],
      }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1", "u-2"]))

    const snapshot = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-1", "u-2"])
    expect(snapshot.members.map((m) => m.uid).sort()).toEqual(["u-1", "u-2"])
  })

  test("marks a group truncated when totalMember exceeds the returned roster or hasMoreMember is set", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-1", "u-2"], { totalMember: 850 }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1", "u-2"]))

    const truncated = await manager.listGroupMembers("uid-1", "g-1")

    expect(truncated.group.totalMember).toBe(850)
    expect(truncated.group.returnedCount).toBe(2)
    expect(truncated.group.isTruncated).toBe(true)

    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-1", "u-2"], { totalMember: 2, hasMoreMember: 1 }),
    )
    const hasMore = await manager.listGroupMembers("uid-1", "g-1")
    expect(hasMore.group.isTruncated).toBe(true)
  })

  test("fails the whole request when any profile batch fails", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    const ids = Array.from({ length: 25 }, (_, i) => `u-${i + 1}`)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(ids))
    mocks.getGroupMembersInfo
      .mockResolvedValueOnce(profiles(ids.slice(0, 20)))
      .mockRejectedValueOnce(new Error("batch failed"))

    await expect(manager.listGroupMembers("uid-1", "g-1")).rejects.toThrow(
      "batch failed",
    )
  })

  test("throws GroupNotFoundError when Zalo has no such group", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue({ gridInfoMap: {} })

    const error = await manager
      .listGroupMembers("uid-1", "g-404")
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(GroupNotFoundError)
    expect(mocks.getGroupMembersInfo).not.toHaveBeenCalled()
  })

  test("throws SessionNotConnectedError when the account has no session", async () => {
    manager = buildManager()

    const error = await manager
      .listGroupMembers("uid-1", "g-1")
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(SessionNotConnectedError)
    expect(mocks.getGroupInfo).not.toHaveBeenCalled()
  })

  test("enforces the per-group refresh cooldown", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1"]))
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1"]))

    await manager.listGroupMembers("uid-1", "g-1", { refresh: true })
    const error = await manager
      .listGroupMembers("uid-1", "g-1", { refresh: true })
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(RefreshCooldownError)
    expect((error as RefreshCooldownError).retryAfterSeconds).toBeGreaterThan(0)
    expect((error as RefreshCooldownError).refreshCooldownUntil).toBeInstanceOf(
      Date,
    )
    expect(mocks.getGroupInfo).toHaveBeenCalledTimes(1)
  })

  test("counts actual Zalo calls against the per-account budget and rejects background work first", async () => {
    manager = buildManager({ memberCallsPerMinute: 2 })
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1"]))
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1"]))

    await manager.listGroupMembers("uid-1", "g-1")
    const error = await manager
      .listGroupMembers("uid-1", "g-1", { priority: "background" })
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(MemberRateLimitedError)
    expect((error as MemberRateLimitedError).retryAfterSeconds).toBeGreaterThan(
      0,
    )
    expect(mocks.getGroupInfo).toHaveBeenCalledTimes(1)
    expect(mocks.getGroupMembersInfo).toHaveBeenCalledTimes(1)
  })

  test("backs off non-interactive work after an upstream 429 or 5xx", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockRejectedValue(
      Object.assign(new Error("Too many requests"), { status: 429 }),
    )

    const error = await manager
      .listGroupMembers("uid-1", "g-1", { priority: "background" })
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(MemberRateLimitedError)
    expect((error as MemberRateLimitedError).retryAfterSeconds).toBeGreaterThan(
      0,
    )
    const second = await manager
      .listGroupMembers("uid-1", "g-1", { priority: "background" })
      .catch((err: unknown) => err)
    expect(second).toBeInstanceOf(MemberRateLimitedError)
    expect(mocks.getGroupInfo).toHaveBeenCalledTimes(1)
  })
})
