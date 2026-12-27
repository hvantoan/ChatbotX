import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findLatestUnrepliedForConversation: vi.fn(),
  clear: vi.fn(),
  enqueue: vi.fn(),
  processAutomatedResponse: vi.fn(),
  loggerInfo: vi.fn(),
}))

vi.mock("@inboxos.io/automated-response", () => ({
  getAutomatedResponseQueueKey: ({
    conversationId,
    contactInboxId,
  }: {
    conversationId: string
    contactInboxId: string
  }) => `automated-response:${conversationId}-${contactInboxId}:messages`,
}))

vi.mock("@inboxos.io/business", () => ({
  autoReplyUnrepliedService: {
    findLatestUnrepliedForConversation:
      mocks.findLatestUnrepliedForConversation,
  },
}))

vi.mock("@inboxos.io/redis", () => ({
  simpleQueue: {
    clear: mocks.clear,
    enqueue: mocks.enqueue,
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
  },
}))

vi.mock("../src/integration/handlers/automated-response/index", () => ({
  processAutomatedResponse: mocks.processAutomatedResponse,
}))

const { replyIfUnreplied } = await import(
  "../src/integration/handlers/automated-response/reply-if-unreplied"
)

describe("replyIfUnreplied", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.clear.mockResolvedValue(undefined)
    mocks.enqueue.mockResolvedValue(undefined)
    mocks.processAutomatedResponse.mockResolvedValue(undefined)
  })

  test("does nothing when latest message is already answered or missing", async () => {
    mocks.findLatestUnrepliedForConversation.mockResolvedValueOnce(null)

    await replyIfUnreplied({ workspaceId: "ws-1", conversationId: "conv-1" })

    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.processAutomatedResponse).not.toHaveBeenCalled()
  })

  test("does nothing when bot is disabled or latest message has no answerable content", async () => {
    mocks.findLatestUnrepliedForConversation.mockResolvedValueOnce({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      messageId: "msg-1",
      createdAt: new Date(),
      botEnabled: false,
      hasAnswerableContent: true,
    })
    await replyIfUnreplied({ workspaceId: "ws-1", conversationId: "conv-1" })

    mocks.findLatestUnrepliedForConversation.mockResolvedValueOnce({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      messageId: "msg-1",
      createdAt: new Date(),
      botEnabled: true,
      hasAnswerableContent: false,
    })
    await replyIfUnreplied({ workspaceId: "ws-1", conversationId: "conv-1" })

    expect(mocks.clear).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.processAutomatedResponse).not.toHaveBeenCalled()
  })

  test("replaces stale queue entries, enqueues the latest unanswered message, and invokes processAutomatedResponse", async () => {
    mocks.findLatestUnrepliedForConversation.mockResolvedValueOnce({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      messageId: "msg-19",
      createdAt: new Date("2026-12-27T04:39:40.000Z"),
      botEnabled: true,
      hasAnswerableContent: true,
    })

    await replyIfUnreplied({ workspaceId: "ws-1", conversationId: "conv-1" })

    expect(mocks.clear).toHaveBeenCalledWith(
      "automated-response:conv-1-ci-1:messages",
    )
    expect(mocks.enqueue).toHaveBeenCalledWith(
      "automated-response:conv-1-ci-1:messages",
      "msg-19",
      3600,
    )
    expect(mocks.processAutomatedResponse).toHaveBeenCalledWith({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      messageId: "msg-19",
    })
  })
})
