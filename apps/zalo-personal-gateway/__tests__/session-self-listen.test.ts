import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const {
  zaloOptions,
  listenerHandlers,
  getUserInfo,
  fetchAccountInfo,
  getGroupInfo,
} = vi.hoisted(() => ({
  zaloOptions: [] as Record<string, unknown>[],
  listenerHandlers: new Map<string, (...args: unknown[]) => void>(),
  getUserInfo: vi.fn(),
  fetchAccountInfo: vi.fn(),
  getGroupInfo: vi.fn(),
}))

vi.mock("zca-js", () => {
  class MockListener {
    on(event: string, cb: (...args: unknown[]) => void) {
      listenerHandlers.set(event, cb)
    }
    start() {
      // No real socket is opened.
    }
    stop() {
      // No-op.
    }
    requestOldMessages() {
      // No initial sync in these tests.
    }
  }
  const api = {
    listener: new MockListener(),
    getOwnId: () => "own-uid",
    getUserInfo,
    getGroupInfo,
    fetchAccountInfo,
  }
  class Zalo {
    constructor(options: Record<string, unknown>) {
      zaloOptions.push(options)
    }
    login() {
      return Promise.resolve(api)
    }
  }
  return {
    Zalo,
    ThreadType: { User: 0, Group: 1 },
    CloseReason: { DuplicateConnection: 1, KickConnection: 2 },
  }
})

import { ThreadType } from "zca-js"
import { RedisListenerLock } from "../src/lock"
import { ZaloSessionManager } from "../src/session-manager"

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
  credentials: {
    imei: "imei-1",
    cookie: [],
    userAgent: "ua",
  },
  webhookUrl: "http://builder.test/webhook",
}

const message = (props: {
  threadId: string
  isSelf: boolean
  type: number
  text: string
  msgId: string
}) => ({
  type: props.type,
  threadId: props.threadId,
  isSelf: props.isSelf,
  data: {
    msgId: props.msgId,
    cliMsgId: `${props.msgId}-cli`,
    uidFrom: props.isSelf ? "own-uid" : props.threadId,
    dName: props.isSelf ? "Owner" : "Alice",
    ts: "1700000000000",
    content: props.text,
    msgType: "webchat",
  },
})

const webhookPayloads = () => {
  const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
  return fetchMock.mock.calls.map((call) =>
    JSON.parse(String((call[1] as { body: string }).body)),
  )
}

describe("ZaloSessionManager live listener", () => {
  let manager: ZaloSessionManager | null = null

  beforeEach(() => {
    zaloOptions.length = 0
    listenerHandlers.clear()
    getUserInfo.mockReset()
    fetchAccountInfo.mockReset()
    getGroupInfo.mockReset()
    // Group messages are enriched from Zalo; an empty map keeps the payload
    // exactly as received.
    getGroupInfo.mockResolvedValue({ gridInfoMap: {} })
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }))
  })

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    vi.unstubAllGlobals()
  })

  test("the live session listens to self messages; the throwaway verify login does not", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    expect(zaloOptions).toHaveLength(1)
    expect(zaloOptions[0]?.selfListen).toBe(true)

    fetchAccountInfo.mockResolvedValue({
      profile: { displayName: "Owner" },
    })
    await manager.verifyCredentials(startInput.credentials)

    expect(zaloOptions).toHaveLength(2)
    expect(zaloOptions[1]?.selfListen).toBe(false)
  })

  test("forwards a self 1-1 message with the peer's profile as the thread", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    getUserInfo.mockResolvedValue({
      changed_profiles: {
        "peer-1": { displayName: "Alice Nguyen", avatar: "http://a/1.jpg" },
      },
    })

    listenerHandlers.get("message")?.(
      message({
        threadId: "peer-1",
        isSelf: true,
        type: ThreadType.User,
        text: "Da gui",
        msgId: "zalo-msg-1",
      }),
    )

    await vi.waitFor(() => {
      expect(webhookPayloads()).toHaveLength(1)
    })
    expect(webhookPayloads()[0]).toMatchObject({
      threadId: "peer-1",
      threadType: "user",
      isSelf: true,
      messageId: "zalo-msg-1",
      text: "Da gui",
      threadName: "Alice Nguyen",
      threadAvatar: "http://a/1.jpg",
    })
  })

  test("forwards a self group message without a profile lookup", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(
      message({
        threadId: "group-9",
        isSelf: true,
        type: ThreadType.Group,
        text: "Chao ca nha",
        msgId: "zalo-msg-2",
      }),
    )

    await vi.waitFor(() => {
      expect(webhookPayloads()).toHaveLength(1)
    })
    expect(webhookPayloads()[0]).toMatchObject({
      threadId: "group-9",
      threadType: "group",
      isSelf: true,
      messageId: "zalo-msg-2",
    })
    expect(getUserInfo).not.toHaveBeenCalled()
  })

  test("still forwards a contact's message unchanged", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(
      message({
        threadId: "peer-2",
        isSelf: false,
        type: ThreadType.User,
        text: "Shop oi",
        msgId: "zalo-msg-3",
      }),
    )

    await vi.waitFor(() => {
      expect(webhookPayloads()).toHaveLength(1)
    })
    expect(webhookPayloads()[0]).toMatchObject({
      threadId: "peer-2",
      isSelf: false,
      messageId: "zalo-msg-3",
      senderName: "Alice",
    })
    expect(getUserInfo).not.toHaveBeenCalled()
  })

  test("a profile lookup failure still forwards the self message", async () => {
    manager = buildManager()
    await manager.startAccount(startInput)
    getUserInfo.mockRejectedValue(new Error("zalo unavailable"))

    listenerHandlers.get("message")?.(
      message({
        threadId: "peer-3",
        isSelf: true,
        type: ThreadType.User,
        text: "Hoi tham",
        msgId: "zalo-msg-4",
      }),
    )

    await vi.waitFor(() => {
      expect(webhookPayloads()).toHaveLength(1)
    })
    expect(webhookPayloads()[0]).toMatchObject({
      threadId: "peer-3",
      isSelf: true,
      messageId: "zalo-msg-4",
    })
  })
})
