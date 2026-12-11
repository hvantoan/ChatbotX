import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const {
  enqueueAutomatedResponseJob,
  findCandidates,
  listEnabledWorkspaces,
  resolveMany,
  runExclusive,
  lockExists,
  setNumberIfNotExists,
  logInfo,
  logWarn,
  logError,
} = vi.hoisted(() => ({
  enqueueAutomatedResponseJob: vi.fn(),
  findCandidates: vi.fn(),
  listEnabledWorkspaces: vi.fn(),
  resolveMany: vi.fn(),
  runExclusive: vi.fn(
    async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
  ),
  lockExists: vi.fn(async () => false),
  setNumberIfNotExists: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}))

vi.mock("@inboxos.io/automated-response", () => ({
  enqueueAutomatedResponseJob,
}))

vi.mock("@inboxos.io/business", () => ({
  aiPauseService: { resolveMany },
  autoReplyUnrepliedService: { findCandidates, listEnabledWorkspaces },
}))

vi.mock("@inboxos.io/logger", () => ({
  getChildLogger: () => ({ error: logError, info: logInfo, warn: logWarn }),
}))

vi.mock("@inboxos.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@inboxos.io/redis")>()
  return {
    ...actual,
    distributedLock: { runExclusive },
    distributedStore: { exists: lockExists, setNumberIfNotExists },
  }
})

const { sweepAutoReplyUnreplied } = await import(
  "../src/schedule/handlers/sweep-auto-reply-unreplied"
)

const NOW = new Date("2026-05-01T12:00:00.000Z")
const HOUR_MS = 60 * 60 * 1000

type Candidate = {
  conversationId: string
  contactInboxId: string
  messageId: string
  createdAt: Date
  botEnabled: boolean
  hasAnswerableContent: boolean
}

const candidate = (overrides: Partial<Candidate> = {}): Candidate => ({
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  messageId: "msg-1",
  createdAt: new Date("2026-05-01T11:00:00.000Z"),
  botEnabled: true,
  hasAnswerableContent: true,
  ...overrides,
})

const candidates = (count: number, prefix = "conv"): Candidate[] =>
  Array.from({ length: count }, (_, index) =>
    candidate({
      conversationId: `${prefix}-${index}`,
      contactInboxId: `ci-${index}`,
      messageId: `msg-${index}`,
    }),
  )

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
  listEnabledWorkspaces.mockResolvedValue([{ id: "ws-1", windowHours: 24 }])
  findCandidates.mockResolvedValue([])
  resolveMany.mockResolvedValue([])
  setNumberIfNotExists.mockResolvedValue(true)
  lockExists.mockResolvedValue(false)
  enqueueAutomatedResponseJob.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
})

describe("sweepAutoReplyUnreplied", () => {
  test("does nothing at all when no workspace switched the sweep on", async () => {
    listEnabledWorkspaces.mockResolvedValue([])

    await sweepAutoReplyUnreplied()

    expect(findCandidates).not.toHaveBeenCalled()
    expect(enqueueAutomatedResponseJob).not.toHaveBeenCalled()
    expect(logInfo).not.toHaveBeenCalled()
  })

  test("scans under the sweep lock with the lookback window and the 2-minute floor", async () => {
    findCandidates.mockResolvedValue([candidate()])

    await sweepAutoReplyUnreplied()

    expect(runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({ key: "schedule:sweep-auto-reply-unreplied" }),
    )
    expect(findCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        windowStart: new Date(NOW.getTime() - 24 * HOUR_MS),
        olderThan: new Date(NOW.getTime() - 2 * 60 * 1000),
        limit: 50,
      }),
    )
  })

  test("re-queues the message with the sweep's marker and job timings", async () => {
    findCandidates.mockResolvedValue([candidate()])

    await sweepAutoReplyUnreplied()

    // max(24h, 24h) + 1h grace, in seconds.
    const markerTtlSeconds = 25 * 60 * 60
    expect(setNumberIfNotExists).toHaveBeenCalledWith(
      "auto-reply-unreplied:ws-1:msg-1",
      1,
      markerTtlSeconds,
    )
    expect(enqueueAutomatedResponseJob).toHaveBeenCalledWith({
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      messageId: "msg-1",
      delayMs: 0,
      dedupeTtlMs: markerTtlSeconds * 1000,
      messageQueueTtlSeconds: 60 * 60,
    })
  })

  test("a media-only message is never answered", async () => {
    findCandidates.mockResolvedValue([
      candidate({ hasAnswerableContent: false }),
    ])

    await sweepAutoReplyUnreplied()

    expect(enqueueAutomatedResponseJob).not.toHaveBeenCalled()
    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({ scanned: 1, skippedNoText: 1 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("a conversation with the bot switched off is skipped without asking the pause resolver", async () => {
    findCandidates.mockResolvedValue([candidate({ botEnabled: false })])

    await sweepAutoReplyUnreplied()

    expect(resolveMany).not.toHaveBeenCalled()
    expect(enqueueAutomatedResponseJob).not.toHaveBeenCalled()
    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({ scanned: 1, skippedBotOff: 1 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("a paused conversation is skipped and does not consume the cap", async () => {
    findCandidates.mockResolvedValue([
      candidate({ conversationId: "conv-paused", messageId: "msg-paused" }),
    ])
    resolveMany.mockResolvedValue([
      { paused: true, reason: "staff_reply", resumeAt: null, source: null },
    ])

    await sweepAutoReplyUnreplied()

    expect(resolveMany).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationIds: ["conv-paused"],
    })
    expect(enqueueAutomatedResponseJob).not.toHaveBeenCalled()
    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({ scanned: 1, skippedPaused: 1, enqueued: 0 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("enqueues at most 50 conversations per workspace per scan", async () => {
    findCandidates.mockResolvedValue(candidates(60))

    await sweepAutoReplyUnreplied()

    expect(enqueueAutomatedResponseJob).toHaveBeenCalledTimes(50)
    // The page still holds 10 more eligible rows: the cap, not the page, ended it.
    expect(findCandidates).toHaveBeenCalledTimes(1)
  })

  test("reads the next page from the last candidate of the previous one", async () => {
    const firstPage = candidates(50)
    findCandidates
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([candidate({ messageId: "late" })])

    // Every first-page row is skipped, so the scan keeps paging.
    setNumberIfNotExists.mockResolvedValue(false)

    await sweepAutoReplyUnreplied()

    expect(findCandidates).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        cursor: {
          createdAt: firstPage.at(-1)?.createdAt,
          messageId: firstPage.at(-1)?.messageId,
        },
      }),
    )
    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({ skippedDuplicate: 51 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("a marker from an earlier run survives a restart: no second enqueue", async () => {
    findCandidates.mockResolvedValue([candidate()])
    const markers = new Set<string>()
    setNumberIfNotExists.mockImplementation((key: string) => {
      if (markers.has(key)) {
        return Promise.resolve(false)
      }
      markers.add(key)
      return Promise.resolve(true)
    })

    await sweepAutoReplyUnreplied()
    await sweepAutoReplyUnreplied()

    expect(enqueueAutomatedResponseJob).toHaveBeenCalledTimes(1)
    expect(logInfo).toHaveBeenLastCalledWith(
      expect.objectContaining({ skippedDuplicate: 1, enqueued: 0 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("a failed enqueue keeps its marker, logs, and lets the scan continue", async () => {
    findCandidates.mockResolvedValue(candidates(2))
    enqueueAutomatedResponseJob
      .mockRejectedValueOnce(new Error("redis down"))
      .mockResolvedValueOnce(undefined)

    await expect(sweepAutoReplyUnreplied()).resolves.toBeUndefined()

    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error), messageId: "msg-0" }),
      "sweepAutoReplyUnreplied: failed to enqueue the automated response",
    )
    // Both messages claimed a marker; only the second produced a job.
    expect(setNumberIfNotExists).toHaveBeenCalledTimes(2)
    expect(enqueueAutomatedResponseJob).toHaveBeenCalledTimes(2)
    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({ enqueued: 1 }),
      "sweepAutoReplyUnreplied: scan finished",
    )
  })

  test("skips when another run still holds the lock", async () => {
    lockExists.mockResolvedValue(true)
    runExclusive.mockRejectedValueOnce(
      Object.assign(new Error("lock held"), {
        name: "LockAcquisitionError",
        code: "LOCK_ACQUISITION_FAILED",
        key: "schedule:sweep-auto-reply-unreplied",
      }),
    )

    await expect(sweepAutoReplyUnreplied()).resolves.toBeUndefined()

    expect(listEnabledWorkspaces).not.toHaveBeenCalled()
    expect(logWarn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "sweepAutoReplyUnreplied: skipped because another run still holds the lock",
    )
  })

  test("rethrows a failure that is not lock contention", async () => {
    const err = new Error("database is down")
    runExclusive.mockRejectedValueOnce(err)

    await expect(sweepAutoReplyUnreplied()).rejects.toBe(err)
  })

  test("logs one line with every counter for a non-empty scan", async () => {
    listEnabledWorkspaces.mockResolvedValue([
      { id: "ws-1", windowHours: 24 },
      { id: "ws-2", windowHours: 48 },
    ])
    findCandidates
      .mockResolvedValueOnce([candidate()])
      .mockResolvedValueOnce([])

    await sweepAutoReplyUnreplied()

    expect(logInfo).toHaveBeenCalledTimes(1)
    expect(logInfo).toHaveBeenCalledWith(
      {
        workspaces: 2,
        scanned: 1,
        skippedBotOff: 0,
        skippedPaused: 0,
        skippedDuplicate: 0,
        skippedNoText: 0,
        enqueued: 1,
      },
      "sweepAutoReplyUnreplied: scan finished",
    )
    // Each workspace uses its own configured window.
    expect(findCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        windowStart: new Date(NOW.getTime() - 24 * HOUR_MS),
      }),
    )
    expect(findCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-2",
        windowStart: new Date(NOW.getTime() - 48 * HOUR_MS),
      }),
    )
  })
})
