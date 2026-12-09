import { beforeEach, describe, expect, test, vi } from "vitest"

const WORKSPACE_ID = "ws-1"
const CONVERSATION_ID = "cv-1"
const INBOX_ID = "inbox-1"
const NOW = new Date("2026-12-09T03:00:00.000Z")
const MINUTE = 60_000

const mocks = vi.hoisted(() => ({
  findWorkspaceSettings: vi.fn(),
  listChannels: vi.fn(),
  extendStaffReplyPause: vi.fn(),
  settleExpiredPause: vi.fn(),
  listDueResumes: vi.fn(),
  markPendingSkipped: vi.fn(),
  findConversationsByIds: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  aiPauseSettingsRepository: {
    findWorkspace: mocks.findWorkspaceSettings,
    findChannel: vi.fn(),
    listChannels: mocks.listChannels,
  },
  conversationAiPauseRepository: {
    extendStaffReplyPause: mocks.extendStaffReplyPause,
    settleExpiredPause: mocks.settleExpiredPause,
    listDueResumes: mocks.listDueResumes,
  },
  aiDraftRepository: { markPendingSkipped: mocks.markPendingSkipped },
}))
vi.mock("@inboxos.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@inboxos.io/redis")>()
  return {
    ...actual,
    // Settings reads are cached in production; the test observes the uncached
    // path so a settings write is visible on the next call.
    withCache: (_key: string, fn: () => unknown) => fn(),
    invalidateCacheByTags: vi.fn(),
  }
})
vi.mock("../src/conversation/service", () => ({
  conversationService: { findManyByIds: mocks.findConversationsByIds },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { aiPauseService } = await import("../src/ai-pause/service")

const settingsRow = (overrides: Record<string, unknown> = {}) => ({
  id: "aps-ws",
  createdAt: NOW,
  updatedAt: NOW,
  workspaceId: WORKSPACE_ID,
  inboxId: null,
  staffReplyAutoPauseEnabled: null,
  staffReplyAutoPauseMinutes: null,
  workingHoursId: null,
  scheduleDirection: null,
  defaultMode: null,
  killSwitchEnabled: false,
  killSwitchEnabledAt: null,
  killSwitchEnabledByUserId: null,
  killSwitchReason: null,
  ...overrides,
})

const conversationRow = (overrides: Record<string, unknown> = {}) => ({
  id: CONVERSATION_ID,
  workspaceId: WORKSPACE_ID,
  aiPauseMode: null,
  aiPausedUntil: null,
  aiPausedAt: null,
  aiPausedByUserId: null,
  assignedUserId: null,
  assignedInboxTeamId: null,
  contactInboxes: [{ id: "ci-1", inboxId: INBOX_ID, lastMessageAt: NOW }],
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findWorkspaceSettings.mockResolvedValue(null)
  mocks.listChannels.mockResolvedValue([])
  mocks.extendStaffReplyPause.mockResolvedValue({
    id: CONVERSATION_ID,
    workspaceId: WORKSPACE_ID,
    aiPauseMode: "staff_reply",
    aiPausedUntil: new Date(NOW.getTime() + 30 * MINUTE),
    aiPausedAt: NOW,
    aiPausedByUserId: "user-1",
  })
  mocks.markPendingSkipped.mockResolvedValue(0)
  mocks.findConversationsByIds.mockResolvedValue([conversationRow()])
})

describe("recordStaffReply (AC-05)", () => {
  test("pauses the AI for the default window and skips the turn's draft", async () => {
    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      pausedByUserId: "user-1",
      at: NOW,
    })

    expect(mocks.extendStaffReplyPause).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      mode: "staff_reply",
      pausedUntil: new Date(NOW.getTime() + 30 * MINUTE),
      pausedAt: NOW,
      pausedByUserId: "user-1",
    })
    expect(mocks.markPendingSkipped).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      skipReason: "staff_replied",
      resolvedAt: NOW,
    })
  })

  test("never touches botEnabled/botResumeAt or the waiting window", async () => {
    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      at: NOW,
    })

    const payload = mocks.extendStaffReplyPause.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >
    expect(Object.keys(payload).sort()).toEqual([
      "conversationId",
      "mode",
      "pausedAt",
      "pausedByUserId",
      "pausedUntil",
      "workspaceId",
    ])
  })

  test("a second staff message pushes the instant forward", async () => {
    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      at: NOW,
    })
    const later = new Date(NOW.getTime() + 10 * MINUTE)
    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      at: later,
    })

    expect(mocks.extendStaffReplyPause).toHaveBeenCalledTimes(2)
    expect(mocks.extendStaffReplyPause.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        mode: "staff_reply",
        pausedUntil: new Date(later.getTime() + 30 * MINUTE),
      }),
    )
  })

  test("does nothing when the channel disabled the staff-reply pause", async () => {
    mocks.listChannels.mockResolvedValue([
      settingsRow({
        id: "aps-channel",
        inboxId: INBOX_ID,
        staffReplyAutoPauseEnabled: false,
      }),
    ])

    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      at: NOW,
    })

    expect(mocks.extendStaffReplyPause).not.toHaveBeenCalled()
    expect(mocks.markPendingSkipped).not.toHaveBeenCalled()
  })

  test("0 minutes means 'until a human resumes', stored as indefinite", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ staffReplyAutoPauseMinutes: 0 }),
    )

    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      at: NOW,
    })

    expect(mocks.extendStaffReplyPause).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "indefinite", pausedUntil: null }),
    )
  })

  test("a failed settings read never breaks the send", async () => {
    mocks.listChannels.mockRejectedValue(new Error("redis is down"))

    await expect(
      aiPauseService.recordStaffReply({
        workspaceId: WORKSPACE_ID,
        conversationId: CONVERSATION_ID,
        at: NOW,
      }),
    ).resolves.toBeUndefined()

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE_ID }),
      "Unable to record the staff-reply AI pause",
    )
  })

  test("a conversation of another workspace is ignored", async () => {
    mocks.findConversationsByIds.mockResolvedValue([])

    await aiPauseService.recordStaffReply({
      workspaceId: WORKSPACE_ID,
      conversationId: "cv-other",
      at: NOW,
    })

    expect(mocks.extendStaffReplyPause).not.toHaveBeenCalled()
  })
})

describe("settleExpiredPauses (AC-06)", () => {
  const dueRow = (id: string, workspaceId = WORKSPACE_ID) => ({
    id,
    workspaceId,
    aiPauseMode: "timed" as const,
    aiPausedUntil: new Date(NOW.getTime() - MINUTE),
    aiPausedAt: NOW,
    aiPausedByUserId: null,
  })

  test("settles each due row with a workspace-scoped guarded write", async () => {
    mocks.listDueResumes.mockResolvedValueOnce([
      dueRow("cv-1"),
      { ...dueRow("cv-2", "ws-2"), aiPauseMode: "staff_reply" as const },
    ])
    mocks.settleExpiredPause.mockResolvedValue(dueRow("cv-1"))

    const result = await aiPauseService.settleExpiredPauses({ at: NOW })

    expect(result).toEqual({ settled: 2, batches: 1 })
    expect(mocks.settleExpiredPause).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "cv-1",
      until: NOW,
    })
    expect(mocks.settleExpiredPause).toHaveBeenCalledWith({
      workspaceId: "ws-2",
      conversationId: "cv-2",
      until: NOW,
    })
  })

  test("a row that a staff message extended in between is not counted", async () => {
    mocks.listDueResumes.mockResolvedValueOnce([dueRow("cv-1")])
    mocks.settleExpiredPause.mockResolvedValue(null)

    const result = await aiPauseService.settleExpiredPauses({ at: NOW })

    expect(result.settled).toBe(0)
  })

  test("running twice is a no-op once the rows are settled", async () => {
    mocks.listDueResumes
      .mockResolvedValueOnce([dueRow("cv-1")])
      .mockResolvedValue([])
    mocks.settleExpiredPause.mockResolvedValue(dueRow("cv-1"))

    const first = await aiPauseService.settleExpiredPauses({ at: NOW })
    const second = await aiPauseService.settleExpiredPauses({ at: NOW })

    expect(first.settled).toBe(1)
    expect(second).toEqual({ settled: 0, batches: 0 })
    expect(mocks.settleExpiredPause).toHaveBeenCalledTimes(1)
  })

  test("honours the batch size and the per-run page cap", async () => {
    // Every page looks full, so only the cap stops the loop.
    mocks.listDueResumes.mockImplementation(
      async ({ limit }: { limit: number }) =>
        Array.from({ length: limit }, (_unused, index) =>
          dueRow(`cv-${index}`),
        ),
    )
    mocks.settleExpiredPause.mockResolvedValue(dueRow("cv-1"))

    const result = await aiPauseService.settleExpiredPauses({
      at: NOW,
      batchSize: 2,
      maxBatches: 3,
    })

    expect(mocks.listDueResumes).toHaveBeenCalledTimes(3)
    expect(mocks.listDueResumes).toHaveBeenCalledWith({ until: NOW, limit: 2 })
    expect(result).toEqual({ settled: 6, batches: 3 })
  })

  test("a short page ends the scan without another read", async () => {
    mocks.listDueResumes.mockResolvedValueOnce([dueRow("cv-1")])
    mocks.settleExpiredPause.mockResolvedValue(dueRow("cv-1"))

    await aiPauseService.settleExpiredPauses({ at: NOW, batchSize: 5 })

    expect(mocks.listDueResumes).toHaveBeenCalledTimes(1)
  })
})
