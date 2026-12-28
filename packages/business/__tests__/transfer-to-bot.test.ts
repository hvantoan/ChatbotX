import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findManyByIds: vi.fn(),
  enableBotState: vi.fn(),
  resolveMany: vi.fn(),
  resumeConversation: vi.fn(),
  queueAdd: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@inboxos.io/worker-config", () => ({
  AIJobAction: { replyIfUnreplied: "replyIfUnreplied" },
  aiAgentQueue: { add: mocks.queueAdd },
}))

vi.mock("../src/conversation/service", () => ({
  conversationService: {
    findManyByIds: mocks.findManyByIds,
    enableBotState: mocks.enableBotState,
  },
}))

vi.mock("../src/ai-pause/service", () => ({
  aiPauseService: {
    resolveMany: mocks.resolveMany,
    resumeConversation: mocks.resumeConversation,
  },
}))

vi.mock("../src/logger", () => ({
  logger: {
    error: mocks.loggerError,
  },
}))

const { transferConversationsToBot } = await import(
  "../src/conversation/transfer-to-bot"
)

const triggerContext = {
  triggerSource: "api" as const,
  triggerHandler: "enableBotAction",
  triggerType: "conversation_transferred_to_bot",
}

describe("transferConversationsToBot", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.enableBotState.mockResolvedValue(undefined)
    mocks.resumeConversation.mockResolvedValue(undefined)
    mocks.queueAdd.mockResolvedValue(undefined)
  })

  test("returns early when no ids or no matching workspace conversations exist", async () => {
    await transferConversationsToBot({
      workspaceId: "ws-1",
      ids: [],
      triggerContext,
    })
    expect(mocks.findManyByIds).not.toHaveBeenCalled()

    mocks.findManyByIds.mockResolvedValueOnce([])
    await transferConversationsToBot({
      workspaceId: "ws-1",
      ids: ["foreign-conv"],
      triggerContext,
    })
    expect(mocks.enableBotState).not.toHaveBeenCalled()
    expect(mocks.resolveMany).not.toHaveBeenCalled()
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("enables bot, lifts resumable AI pause, respects kill switch and schedule, and enqueues replyIfUnreplied", async () => {
    mocks.findManyByIds.mockResolvedValueOnce([
      { id: "c-1", contactId: "ct-1" },
      { id: "c-2", contactId: "ct-2" },
      { id: "c-3", contactId: "ct-3" },
      { id: "c-4", contactId: "ct-4" },
    ])
    mocks.resolveMany.mockResolvedValueOnce([
      { paused: true, reason: "workspace_default" },
      { paused: true, reason: "kill_switch" },
      { paused: true, reason: "schedule" },
      { paused: false, reason: null },
    ])

    await transferConversationsToBot({
      workspaceId: "ws-1",
      ids: ["c-1", "c-2", "c-3", "c-4"],
      userId: "u-1",
      triggerContext,
    })

    expect(mocks.enableBotState).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversations: [
        { id: "c-1", contactId: "ct-1" },
        { id: "c-2", contactId: "ct-2" },
        { id: "c-3", contactId: "ct-3" },
        { id: "c-4", contactId: "ct-4" },
      ],
      userId: "u-1",
      triggerContext,
    })
    expect(mocks.resumeConversation).toHaveBeenCalledTimes(1)
    expect(mocks.resumeConversation).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "c-1",
      pausedByUserId: "u-1",
      skipReplyIfUnreplied: true,
    })
    expect(mocks.queueAdd).toHaveBeenCalledTimes(4)
    for (const id of ["c-1", "c-2", "c-3", "c-4"]) {
      expect(mocks.queueAdd).toHaveBeenCalledWith(
        "replyIfUnreplied",
        {
          type: "replyIfUnreplied",
          data: { workspaceId: "ws-1", conversationId: id },
        },
        {
          jobId: `reply-if-unreplied-${id}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
      expect(`reply-if-unreplied-${id}`).not.toContain(":")
    }
  })

  test("logs and still enqueues replyIfUnreplied when lifting AI pause fails", async () => {
    mocks.findManyByIds.mockResolvedValueOnce([
      { id: "c-1", contactId: "ct-1" },
    ])
    mocks.resolveMany.mockRejectedValueOnce(new Error("redis down"))

    await transferConversationsToBot({
      workspaceId: "ws-1",
      ids: ["c-1"],
      triggerContext,
    })

    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        conversationIds: ["c-1"],
      }),
      "transferConversationsToBot: failed to lift AI pause",
    )
    expect(mocks.queueAdd).toHaveBeenCalledTimes(1)
  })
})
