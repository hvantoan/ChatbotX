import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sendTyping: vi.fn(),
  debug: vi.fn(),
}))

vi.mock("../src/lib/gateway-client", () => ({
  gatewayClient: {
    sendMessage: vi.fn(),
    sendTyping: mocks.sendTyping,
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: mocks.debug,
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

const { conversationHandlers } = await import("../src/handlers/conversation")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sendTyping.mockResolvedValue({ ok: true })
})

describe("zalo-personal sendTyping handler", () => {
  test("sends typing event for 1-1 user thread", async () => {
    await conversationHandlers.sendTyping({
      ctx: { auth: { zaloUid: "owner-1" } } as never,
      data: {
        contact: { sourceId: "user-42" },
        typing: true,
        seconds: 5,
      } as never,
    })

    expect(mocks.sendTyping).toHaveBeenCalledWith({
      zaloUid: "owner-1",
      threadId: "user-42",
      threadType: "user",
    })
  })

  test("sends typing event for group thread by stripping group prefix", async () => {
    await conversationHandlers.sendTyping({
      ctx: { auth: { zaloUid: "owner-1" } } as never,
      data: {
        contact: { sourceId: "group:123456" },
        typing: true,
        seconds: 5,
      } as never,
    })

    expect(mocks.sendTyping).toHaveBeenCalledWith({
      zaloUid: "owner-1",
      threadId: "123456",
      threadType: "group",
    })
  })

  test("does nothing when typing is false", async () => {
    await conversationHandlers.sendTyping({
      ctx: { auth: { zaloUid: "owner-1" } } as never,
      data: {
        contact: { sourceId: "user-42" },
        typing: false,
        seconds: 0,
      } as never,
    })

    expect(mocks.sendTyping).not.toHaveBeenCalled()
  })

  test("swallows gateway typing errors and logs at debug level", async () => {
    mocks.sendTyping.mockRejectedValueOnce(new Error("timeout"))

    await expect(
      conversationHandlers.sendTyping({
        ctx: { auth: { zaloUid: "owner-1" } } as never,
        data: {
          contact: { sourceId: "group:999" },
          typing: true,
          seconds: 5,
        } as never,
      }),
    ).resolves.toBeUndefined()

    expect(mocks.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "999",
        threadType: "group",
        zaloUid: "owner-1",
      }),
      "Zalo Personal sendTyping failed",
    )
  })
})
