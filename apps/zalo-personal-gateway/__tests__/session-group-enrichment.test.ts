import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  test,
  vi,
} from "vitest"

const { listenerHandlers, getGroupInfo } = vi.hoisted(() => ({
  listenerHandlers: new Map<string, (...args: unknown[]) => void>(),
  getGroupInfo: vi.fn(),
}))

vi.mock("zca-js", () => {
  class MockListener {
    on(event: string, cb: (...args: unknown[]) => void) {
      listenerHandlers.set(event, cb)
    }
    start() {
      // No socket: the tests fire listener events directly.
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

import { ThreadType } from "zca-js"
import { RedisListenerLock } from "../src/lock"
import { ZaloSessionManager } from "../src/session-manager"

const buildManager = (options?: { groupMetadataCacheTtlMs?: number }) => {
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
  webhookUrl: "https://builder.test/integrations/zalo_personal/webhook",
}

const groupMessage = (id: string) => ({
  type: ThreadType.Group,
  threadId: "g-1",
  isSelf: false,
  data: {
    msgId: id,
    cliMsgId: `${id}-cli`,
    ts: "1700000000000",
    uidFrom: "u-2",
    dName: "Bob",
    content: `hello ${id}`,
    msgType: "webchat",
  },
})

const payloads = (): Record<string, unknown>[] =>
  (globalThis.fetch as unknown as Mock).mock.calls.map((call) =>
    JSON.parse(String((call[1] as { body: string }).body)),
  )

describe("ZaloSessionManager live group messages", () => {
  let manager: ZaloSessionManager | null = null

  beforeEach(() => {
    listenerHandlers.clear()
    getGroupInfo.mockReset()
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }))
  })

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    vi.unstubAllGlobals()
  })

  test("names a live group message from Zalo and caches the lookup per account", async () => {
    getGroupInfo.mockResolvedValue({
      gridInfoMap: { "g-1": { name: "Team Alpha", avt: "http://a/1.jpg" } },
    })
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-1"))
    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(1)
    })

    listenerHandlers.get("message")?.(groupMessage("m-2"))
    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(2)
    })

    // Second message is a cache hit: one Zalo call for two messages.
    expect(getGroupInfo).toHaveBeenCalledTimes(1)
    expect(getGroupInfo).toHaveBeenCalledWith(["g-1"])
    for (const payload of payloads()) {
      expect(payload.threadName).toBe("Team Alpha")
      expect(payload.threadAvatar).toBe("http://a/1.jpg")
    }
  })

  test("looks the group up again once the cached entry expires", async () => {
    getGroupInfo.mockResolvedValue({
      gridInfoMap: { "g-1": { name: "Team Alpha", avt: "http://a/1.jpg" } },
    })
    manager = buildManager({ groupMetadataCacheTtlMs: 1 })
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-3"))
    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(1)
    })

    // Past the cache TTL the next message must look the group up again.
    await new Promise((resolve) => setTimeout(resolve, 5))

    listenerHandlers.get("message")?.(groupMessage("m-4"))
    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(2)
    })
    expect(getGroupInfo).toHaveBeenCalledTimes(2)
  })

  test("a failed lookup still forwards the message without a thread name", async () => {
    getGroupInfo.mockRejectedValue(new Error("zalo unavailable"))
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-5"))

    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(1)
    })
    const payload = payloads()[0]
    expect(payload?.messageId).toBe("m-5")
    expect(payload?.threadId).toBe("g-1")
    expect(payload).not.toHaveProperty("threadName")
    expect(payload).not.toHaveProperty("threadAvatar")
  })

  test("a group Zalo returns no metadata for is forwarded unchanged", async () => {
    getGroupInfo.mockResolvedValue({ gridInfoMap: {} })
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-6"))

    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(1)
    })
    expect(payloads()[0]).not.toHaveProperty("threadName")
  })
})
