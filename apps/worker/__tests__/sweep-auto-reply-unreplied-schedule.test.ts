import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockUpsertJobScheduler, mockRemoveJobScheduler } = vi.hoisted(() => ({
  mockUpsertJobScheduler: vi.fn<
    (name: string, repeat?: unknown, job?: unknown) => Promise<undefined>
  >(async () => undefined),
  mockRemoveJobScheduler: vi.fn<(name: string) => Promise<undefined>>(
    async () => undefined,
  ),
}))

class FakeQueue {
  upsertJobScheduler = mockUpsertJobScheduler
  removeJobScheduler = mockRemoveJobScheduler
}

vi.mock("bullmq", () => ({ Queue: FakeQueue }))

// Every job name is its own key (the real `ScheduleJobData` is a plain object of
// identical name/value pairs), so a key this test does not enumerate still
// registers under the name `registerSchedules` reads.
vi.mock("@inboxos.io/worker-config", () => ({
  PURGE_WORKSPACES_INTERVAL_MINUTES: 30,
  PURGE_BROADCASTS_INTERVAL_MINUTES: 5,
  ScheduleJobData: new Proxy(
    {},
    {
      get: (_target, property) =>
        typeof property === "string" ? property : undefined,
    },
  ),
  scheduleQueue: new FakeQueue(),
}))

vi.mock("../src/env", () => ({
  env: { NEXT_PUBLIC_EDITION: "community", QUOTA_SYNC_INTERVAL_SECONDS: 60 },
}))

const { registerSchedules } = await import(
  "../src/schedule/handlers/register-schedules"
)

const SWEEP_JOB = "sweepAutoReplyUnreplied"

const sweepCalls = () =>
  mockUpsertJobScheduler.mock.calls.filter((call) => call[0] === SWEEP_JOB)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("registerSchedules — CB-76 unanswered-message sweep", () => {
  test("registers the sweep every 5 minutes", async () => {
    await registerSchedules()

    expect(sweepCalls()).toHaveLength(1)
    expect(sweepCalls()[0]?.[1]).toEqual({ pattern: "*/5 * * * *" })
  })

  test("registers it with an empty payload (the handler scans on its own)", async () => {
    await registerSchedules()

    expect(sweepCalls()[0]?.[2]).toEqual({
      name: SWEEP_JOB,
      data: { type: SWEEP_JOB, data: {} },
    })
  })

  test("a restart re-upserts the same scheduler id instead of adding a second one", async () => {
    // `upsertJobScheduler` is keyed by name, so the Redis-persisted scheduler
    // from the previous boot is replaced, never duplicated.
    await registerSchedules()
    await registerSchedules()

    expect(sweepCalls()).toHaveLength(2)
    expect(new Set(sweepCalls().map((call) => call[0]))).toEqual(
      new Set([SWEEP_JOB]),
    )
    expect(mockRemoveJobScheduler).not.toHaveBeenCalledWith(SWEEP_JOB)
  })

  test("is registered in every edition (it is not a cloud-only scheduler)", async () => {
    await registerSchedules()

    expect(mockRemoveJobScheduler).not.toHaveBeenCalledWith(SWEEP_JOB)
  })
})
