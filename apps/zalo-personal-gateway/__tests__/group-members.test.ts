import { afterEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getGroupInfo: vi.fn(),
  getGroupMembersInfo: vi.fn(),
}))

vi.mock("zca-js", () => {
  class MockListener {
    on() {
      // No-op: this suite never fires listener events.
    }
    start() {
      // No-op: no real socket is opened.
    }
    stop() {
      // No-op.
    }
    requestOldMessages() {
      // No-op.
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
  SessionNotConnectedError,
  ZaloSessionManager,
} from "../src/session-manager"

const buildManager = () => {
  const lock = new RedisListenerLock(
    {
      set: vi.fn().mockResolvedValue("OK"),
      eval: vi.fn().mockResolvedValue(1),
    } as never,
    30_000,
  )
  return new ZaloSessionManager(lock, { maxAccounts: 5 })
}

const startInput = {
  integrationId: "int-1",
  zaloUid: "uid-1",
  credentials: { imei: "imei-1", cookie: [], userAgent: "ua" },
  webhookUrl: "http://localhost:1/webhook",
}

const groupInfo = (memberIds: string[], extra?: Record<string, unknown>) => ({
  gridInfoMap: {
    "g-1": { groupId: "g-1", name: "Team", memberIds, ...extra },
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

  test("returns every member with the display name and Zalo name", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1", "u-2"]))
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1", "u-2"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupInfo).toHaveBeenCalledWith(["g-1"])
    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-1", "u-2"])
    expect(members).toEqual([
      { uid: "u-1", displayName: "Display u-1", zaloName: "Zalo u-1" },
      { uid: "u-2", displayName: "Display u-2", zaloName: "Zalo u-2" },
    ])
  })

  test("resolves a large group in batches of 20 unique member ids", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    const ids = Array.from({ length: 25 }, (_, i) => `u-${i + 1}`)
    mocks.getGroupInfo.mockResolvedValue(groupInfo([...ids, ids[0]]))
    mocks.getGroupMembersInfo.mockImplementation(async (chunk: string[]) =>
      profiles(chunk),
    )

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledTimes(2)
    expect(mocks.getGroupMembersInfo).toHaveBeenNthCalledWith(
      1,
      ids.slice(0, 20),
    )
    expect(mocks.getGroupMembersInfo).toHaveBeenNthCalledWith(2, ids.slice(20))
    expect(members).toHaveLength(25)
    expect(members[24]).toEqual({
      uid: "u-25",
      displayName: "Display u-25",
      zaloName: "Zalo u-25",
    })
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

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(members).toEqual([
      { uid: "u-1", displayName: "Display u-1", zaloName: "Zalo u-1" },
    ])
  })

  test("falls back to the uid when Zalo returns no profile for a member", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(groupInfo(["u-1", "u-2"]))
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(members).toEqual([
      { uid: "u-1", displayName: "Display u-1", zaloName: "Zalo u-1" },
      { uid: "u-2", displayName: "u-2", zaloName: "u-2" },
    ])
  })

  test("uses the inline profiles when the id list comes back empty", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo([], { currentMems: [{ id: "u-9" }, { id: "u-10" }] }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-9", "u-10"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-9", "u-10"])
    expect(members.map((m) => m.uid)).toEqual(["u-9", "u-10"])
  })

  test("widens a truncated id list with the inline profiles", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-1"], { currentMems: [{ id: "u-1" }, { id: "u-2" }] }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1", "u-2"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-1", "u-2"])
    expect(members.map((m) => m.uid)).toEqual(["u-1", "u-2"])
  })

  test("builds the roster from memVerList when the other id sources are empty", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo([], { currentMems: [], memVerList: ["u-1_0", "u-2_3"] }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1", "u-2"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(mocks.getGroupMembersInfo).toHaveBeenCalledWith(["u-1", "u-2"])
    expect(members.map((m) => m.uid)).toEqual(["u-1", "u-2"])
  })

  test("keeps the inline names when Zalo omits a member's profile", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    mocks.getGroupInfo.mockResolvedValue(
      groupInfo(["u-1", "u-2"], {
        currentMems: [{ id: "u-2", dName: "Binh", zaloName: "Tran Van Binh" }],
      }),
    )
    mocks.getGroupMembersInfo.mockResolvedValue(profiles(["u-1"]))

    const members = await manager.listGroupMembers("uid-1", "g-1")

    expect(members).toEqual([
      { uid: "u-1", displayName: "Display u-1", zaloName: "Zalo u-1" },
      { uid: "u-2", displayName: "Binh", zaloName: "Tran Van Binh" },
    ])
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
})
