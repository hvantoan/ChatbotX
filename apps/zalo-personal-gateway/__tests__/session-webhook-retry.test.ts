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

/**
 * Production chờ gần 2 phút cho cả thang thử lại; test dùng mốc 0 để chạy hết
 * các lần thử mà không phải chờ thật.
 */
const RETRY_DELAYS_MS = [0, 0, 0, 0, 0]
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1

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
    webhookRetryDelaysMs: RETRY_DELAYS_MS,
  })
}

const startInput = {
  integrationId: "int-1",
  zaloUid: "uid-1",
  credentials: { imei: "imei-1", cookie: [], userAgent: "ua" },
  webhookUrl: "https://builder.test/integrations/zalo_personal/webhook",
  webhookSecret: "secret-secret-secret",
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

const okResponse = () => ({ ok: true, status: 200 })
const statusResponse = (status: number) => ({ ok: false, status })

const fetchMock = (): Mock => globalThis.fetch as unknown as Mock

const bodies = (): string[] =>
  fetchMock().mock.calls.map((call) =>
    String((call[1] as { body: string }).body),
  )

const payloads = (): Record<string, unknown>[] =>
  bodies().map((body) => JSON.parse(body))

describe("ZaloSessionManager webhook delivery", () => {
  let manager: ZaloSessionManager | null = null

  beforeEach(() => {
    listenerHandlers.clear()
    getGroupInfo.mockReset()
    getGroupInfo.mockResolvedValue({ gridInfoMap: {} })
    requestOldMessages.mockClear()
  })

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    vi.unstubAllGlobals()
  })

  test("retries a 503 and delivers the same body once the builder accepts it", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(statusResponse(503))
        .mockResolvedValueOnce(statusResponse(502))
        .mockResolvedValueOnce(okResponse()),
    )
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-1"))

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(3)
    })
    /** Body y nguyên ở mọi lần thử là thứ cho phép builder khử trùng theo `sourceId`. */
    expect(bodies()[0]).toBe(bodies()[1])
    expect(bodies()[1]).toBe(bodies()[2])
    expect(payloads()[0]?.messageId).toBe("m-1")
  })

  test("retries a 429 as well, since it is a load signal rather than a bad body", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(statusResponse(429))
        .mockResolvedValueOnce(okResponse()),
    )
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-2"))

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(2)
    })
  })

  test("does not retry a 400: the body itself is unacceptable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(statusResponse(400)))
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-3"))

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(1)
    })
    /** Chờ thêm để một lần thử lại lạc sẽ lộ ra trước khi khẳng định là không có. */
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock()).toHaveBeenCalledTimes(1)
  })

  test("retries a network error too", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new Error("ECONNREFUSED"))
        .mockResolvedValueOnce(okResponse()),
    )
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-4"))

    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(2)
    })
  })

  test("holds an exhausted delivery and drains it after the next success", async () => {
    const attemptsByMessage = new Map<string, number>()
    const fetchStub = vi
      .fn()
      .mockImplementation((_url: unknown, init: unknown) => {
        const body = String((init as { body: string }).body)
        const messageId = (JSON.parse(body) as { messageId: string }).messageId
        const attempt = (attemptsByMessage.get(messageId) ?? 0) + 1
        attemptsByMessage.set(messageId, attempt)
        if (messageId === "m-5" && attempt <= MAX_ATTEMPTS) {
          return Promise.resolve(statusResponse(503))
        }
        return Promise.resolve(okResponse())
      })
    vi.stubGlobal("fetch", fetchStub)
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("message")?.(groupMessage("m-5"))

    await vi.waitFor(() => {
      expect(fetchStub).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    })

    listenerHandlers.get("message")?.(groupMessage("m-6"))

    await vi.waitFor(() => {
      expect(payloads().map((payload) => payload.messageId)).toEqual([
        "m-5",
        "m-5",
        "m-5",
        "m-5",
        "m-5",
        "m-5",
        "m-6",
        "m-5",
      ])
    })
  })
})

describe("ZaloSessionManager history sync after an exhausted delivery", () => {
  let manager: ZaloSessionManager | null = null

  beforeEach(() => {
    listenerHandlers.clear()
    getGroupInfo.mockReset()
    getGroupInfo.mockResolvedValue({ gridInfoMap: {} })
    requestOldMessages.mockClear()
  })

  afterEach(async () => {
    if (manager) {
      await manager.stopAccount("uid-1")
      manager = null
    }
    vi.unstubAllGlobals()
  })

  test("asks Zalo for history again on the next connect when a delivery was lost", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(statusResponse(503)))
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("connected")?.()
    await vi.waitFor(() => {
      expect(requestOldMessages).toHaveBeenCalledTimes(2)
    })

    listenerHandlers.get("old_messages")?.(
      [groupMessage("h-1")],
      ThreadType.Group,
    )
    await vi.waitFor(() => {
      expect(fetchMock()).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    })

    /** Kết nối lại sẽ bị bỏ qua nếu cờ còn bật, vì lần đồng bộ đầu đã "chạy". */
    listenerHandlers.get("connected")?.()
    await vi.waitFor(() => {
      expect(requestOldMessages).toHaveBeenCalledTimes(4)
    })
  })

  test("re-requests history after a drain catches up, without waiting for a reconnect", async () => {
    let builderDown = true
    const fetchStub = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(builderDown ? statusResponse(503) : okResponse()),
      )
    vi.stubGlobal("fetch", fetchStub)
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("connected")?.()
    await vi.waitFor(() => {
      expect(requestOldMessages).toHaveBeenCalledTimes(2)
    })

    listenerHandlers.get("old_messages")?.(
      [groupMessage("h-3")],
      ThreadType.Group,
    )
    await vi.waitFor(() => {
      expect(fetchStub).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    })

    builderDown = false
    listenerHandlers.get("message")?.(groupMessage("live-1"))

    await vi.waitFor(() => {
      expect(
        payloads()
          .map((payload) => payload.messageId)
          .slice(-2),
      ).toEqual(["live-1", "h-3"])
      expect(requestOldMessages).toHaveBeenCalledTimes(4)
    })
  })

  test("keeps the initial sync done when every history message was delivered", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse()))
    manager = buildManager()
    await manager.startAccount(startInput)

    listenerHandlers.get("connected")?.()
    await vi.waitFor(() => {
      expect(requestOldMessages).toHaveBeenCalledTimes(2)
    })

    listenerHandlers.get("old_messages")?.(
      [groupMessage("h-2")],
      ThreadType.Group,
    )
    await vi.waitFor(() => {
      expect(payloads()).toHaveLength(1)
    })

    listenerHandlers.get("connected")?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(requestOldMessages).toHaveBeenCalledTimes(2)
  })
})
