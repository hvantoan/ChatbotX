import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  test,
  vi,
} from "vitest"

const { listenerHandlers, getGroupInfo, requestOldMessages } = vi.hoisted(
  () => ({
    listenerHandlers: new Map<string, (...args: unknown[]) => void>(),
    getGroupInfo: vi.fn(),
    requestOldMessages: vi.fn(),
  }),
)

vi.mock("zca-js", () => {
  class MockListener {
    on(event: string, cb: (...args: unknown[]) => void) {
      listenerHandlers.set(event, cb)
    }
    start() {
      /** Không mở socket thật: test tự bắn sự kiện listener. */
    }
    stop() {
      /** Không có gì để dừng. */
    }
    requestOldMessages(...args: unknown[]) {
      requestOldMessages(...args)
    }
  }
  const api = {
    listener: new MockListener(),
    getOwnId: () => "uid-1",
    getGroupInfo,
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
  type GroupEventLike,
  normalizeGroupEvent,
  ZaloSessionManager,
} from "../src/session-manager"

const SHA256_HEX = /^[0-9a-f]{64}$/

const buildManager = () => {
  const lock = new RedisListenerLock(
    {
      set: vi.fn().mockResolvedValue("OK"),
      eval: vi.fn().mockResolvedValue(1),
    } as never,
    30_000,
  )
  return new ZaloSessionManager(lock, {
    maxAccounts: 5,
    webhookRetryDelaysMs: [0],
  })
}

const startInput = {
  integrationId: "int-1",
  zaloUid: "uid-1",
  credentials: { imei: "imei-1", cookie: [], userAgent: "ua" },
  webhookUrl: "https://builder.test/integrations/zalo_personal/webhook",
  webhookSecret: "secret-secret-secret",
}

const groupEvent = (overrides?: {
  type?: string
  data?: Record<string, unknown>
}) =>
  ({
    type: overrides?.type ?? "join",
    act: "act-1",
    threadId: "g-1",
    isSelf: true,
    data: {
      groupId: "g-1",
      groupName: "Nhóm A",
      creatorId: "u-1",
      sourceId: "src-1",
      version: "3",
      time: "1700000005000",
      avt: "https://a/avt",
      fullAvt: "https://a/full",
      updateMembers: [
        {
          id: "u-2",
          dName: "Bob",
          avatar: "https://a/bob",
          avatar_25: "https://a/bob25",
        },
      ],
      ...overrides?.data,
    },
  }) as unknown as GroupEventLike

const okResponse = () => ({ ok: true, status: 200 })
const fetchMock = (): Mock => globalThis.fetch as unknown as Mock
const payloads = (): Record<string, unknown>[] =>
  fetchMock().mock.calls.map((call) =>
    JSON.parse(String((call[1] as { body: string }).body)),
  )

describe("normalizeGroupEvent", () => {
  test.each([
    ["join", "join"],
    ["leave", "leave"],
    ["remove_member", "remove_member"],
    ["block_member", "block_member"],
    ["add_admin", "add_admin"],
    ["remove_admin", "remove_admin"],
    ["update", "update"],
    ["update_avatar", "update_avatar"],
    ["join_request", "join_request"],
    ["new_pin_topic", "other"],
    ["update_setting", "other"],
  ])("maps zca-js type %s to %s", (rawType, expected) => {
    const normalized = normalizeGroupEvent(
      groupEvent({ type: rawType }),
      "uid-1",
      "int-1",
    )
    expect(normalized?.type).toBe(expected)
  })

  test("keeps only the compact member fields and the event time", () => {
    const normalized = normalizeGroupEvent(groupEvent(), "uid-1", "int-1")
    expect(normalized).toEqual({
      eventType: "group_event",
      zaloUid: "uid-1",
      integrationId: "int-1",
      type: "join",
      groupId: "g-1",
      groupName: "Nhóm A",
      avatar: "https://a/full",
      creatorId: "u-1",
      updateMembers: [
        {
          uid: "u-2",
          displayName: "Bob",
          avatar: "https://a/bob",
        },
      ],
      time: 1_700_000_005_000,
      sourceId: "src-1",
      version: "3",
    })
  })

  test("a join request carries no updateMembers and still delivers", () => {
    const normalized = normalizeGroupEvent(
      {
        type: "join_request",
        act: "act-1",
        threadId: "g-1",
        isSelf: false,
        data: {
          uids: ["u-9"],
          totalPending: 1,
          groupId: "g-1",
          time: "1700000005000",
        },
      } as unknown as GroupEventLike,
      "uid-1",
      "int-1",
    )
    expect(normalized?.type).toBe("join_request")
    expect(normalized?.updateMembers).toEqual([])
  })

  test("drops malformed members and falls back to receipt time", () => {
    const normalized = normalizeGroupEvent(
      groupEvent({
        data: {
          time: "not-a-number",
          updateMembers: [
            null,
            "u-2",
            { dName: "no id" },
            { id: "u-3", dName: "   " },
          ],
        },
      }),
      "uid-1",
      "int-1",
    )
    expect(normalized?.updateMembers).toEqual([{ uid: "u-3" }])
    expect(normalized?.time).toBeGreaterThan(0)
  })

  test("returns null without a type or a group id", () => {
    expect(
      normalizeGroupEvent(
        { type: "", threadId: "g-1", data: { groupId: "g-1" } } as never,
        "uid-1",
        "int-1",
      ),
    ).toBeNull()
    expect(
      normalizeGroupEvent(
        {
          type: "join",
          threadId: "",
          data: {},
        } as unknown as GroupEventLike,
        "uid-1",
        "int-1",
      ),
    ).toBeNull()
  })
})

describe("ZaloSessionManager group events", () => {
  let manager: ZaloSessionManager | null = null

  beforeEach(() => {
    listenerHandlers.clear()
    getGroupInfo.mockReset()
    getGroupInfo.mockResolvedValue({ gridInfoMap: {} })
    requestOldMessages.mockClear()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse()))
  })

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    vi.unstubAllGlobals()
  })

  test("registers the group_event listener on connect and forwards a signed envelope", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    expect(listenerHandlers.has("group_event")).toBe(true)
    listenerHandlers.get("group_event")?.(groupEvent())

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(1)
    })
    const payload = payloads()[0]
    expect(payload?.eventType).toBe("group_event")
    expect(payload?.type).toBe("join")
    expect(payload?.groupId).toBe("g-1")
    const signature = (
      fetchMock().mock.calls[0]?.[1] as { headers: Record<string, string> }
    ).headers["X-Zalo-Personal-Signature"]
    expect(signature).toMatch(SHA256_HEX)
  })

  test("keeps the message payload unchanged (no eventType)", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.({
      type: 1,
      threadId: "g-1",
      isSelf: false,
      data: {
        msgId: "m-1",
        cliMsgId: "m-1-cli",
        ts: "1700000000000",
        uidFrom: "u-2",
        dName: "Bob",
        content: "hello",
        msgType: "webchat",
      },
    })

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(1)
    })
    expect(payloads()[0]).not.toHaveProperty("eventType")
    expect(payloads()[0]?.messageId).toBe("m-1")
  })

  test("signals a reconcile on reconnect but not on the first connect", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("connected")?.()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(fetchMock()).not.toHaveBeenCalled()

    listenerHandlers.get("connected")?.()

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(1)
    })
    expect(payloads()[0]).toMatchObject({
      eventType: "group_event",
      type: "reconnect",
      zaloUid: "uid-1",
      integrationId: "int-1",
    })
  })
})
