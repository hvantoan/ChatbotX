import { beforeEach, describe, expect, test, vi } from "vitest"

const settleExpiredPauses = vi.fn()
const runExclusive = vi.fn(
  async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
)
const lockExists = vi.fn()
const info = vi.fn()
const warn = vi.fn()

vi.mock("@inboxos.io/business", () => ({
  aiPauseService: { settleExpiredPauses },
}))
vi.mock("@inboxos.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@inboxos.io/redis")>()
  return {
    ...actual,
    distributedLock: { runExclusive },
    distributedStore: { exists: lockExists },
  }
})
vi.mock("@inboxos.io/logger", () => ({
  getChildLogger: () => ({ info, warn }),
}))

const { resumeExpiredAiPauses } = await import(
  "../src/schedule/handlers/resume-expired-ai-pauses"
)

beforeEach(() => {
  settleExpiredPauses.mockReset()
  settleExpiredPauses.mockResolvedValue({ settled: 0, batches: 0 })
  runExclusive.mockClear()
  lockExists.mockReset()
  lockExists.mockResolvedValue(false)
  info.mockReset()
  warn.mockReset()
})

describe("resumeExpiredAiPauses schedule handler", () => {
  test("settles through the business service under the lock", async () => {
    settleExpiredPauses.mockResolvedValue({ settled: 3, batches: 1 })

    await resumeExpiredAiPauses()

    expect(settleExpiredPauses).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith(
      { settled: 3, batches: 1 },
      "resumeExpiredAiPauses: expired AI pauses settled",
    )
  })

  test("logs nothing when no pause was due", async () => {
    await resumeExpiredAiPauses()

    expect(settleExpiredPauses).toHaveBeenCalledTimes(1)
    expect(info).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  test("skips when another run still holds the lock", async () => {
    lockExists.mockResolvedValue(true)
    runExclusive.mockRejectedValueOnce(
      Object.assign(new Error("lock held"), {
        name: "LockAcquisitionError",
        code: "LOCK_ACQUISITION_FAILED",
        key: "schedule:resume-expired-ai-pauses",
      }),
    )

    await expect(resumeExpiredAiPauses()).resolves.toBeUndefined()

    expect(settleExpiredPauses).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "resumeExpiredAiPauses: skipped because another run still holds the lock",
    )
  })

  test("rethrows a failure that is not lock contention", async () => {
    const err = new Error("database is down")
    runExclusive.mockRejectedValueOnce(err)

    await expect(resumeExpiredAiPauses()).rejects.toBe(err)
  })
})
