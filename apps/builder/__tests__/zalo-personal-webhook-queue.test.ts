// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"
import { createZaloPersonalWebhookQueue } from "../src/lib/zalo-personal-webhook-queue"

const { enqueue, rawAdd } = vi.hoisted(() => ({
  enqueue: vi.fn(async (..._args: unknown[]) => "job-id"),
  rawAdd: vi.fn(async (..._args: unknown[]) => "job-id"),
}))

vi.mock("@inboxos.io/worker-config", () => ({
  IntegrationJobAction: { zaloPersonalGroupEvent: "zaloPersonalGroupEvent" },
  enqueueIntegrationJob: (job: unknown, opts?: unknown) => enqueue(job, opts),
  integrationQueue: { add: (...args: unknown[]) => rawAdd(...args) },
}))

const groupEventJob = {
  type: "zaloPersonalGroupEvent",
  data: {
    integrationType: "zalo_personal",
    integrationIdentifier: "99999",
    payload: { eventType: "group_event", type: "join" },
  },
}

beforeEach(() => {
  enqueue.mockClear()
  rawAdd.mockClear()
})

describe("createZaloPersonalWebhookQueue", () => {
  test("routes a group event through the shared enqueue helper", async () => {
    await createZaloPersonalWebhookQueue().add(
      "zaloPersonalGroupEvent",
      groupEventJob as never,
    )

    expect(enqueue).toHaveBeenCalledWith(groupEventJob, undefined)
    expect(rawAdd).not.toHaveBeenCalled()
  })

  test("keeps a message on the integration queue with its own options", async () => {
    const job = {
      type: "incomingMessage",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {},
      },
    }
    const opts = { jobId: "msg-1" }

    await createZaloPersonalWebhookQueue().add(
      "incomingMessage",
      job as never,
      opts,
    )

    expect(rawAdd).toHaveBeenCalledWith("incomingMessage", job, opts)
    expect(enqueue).not.toHaveBeenCalled()
  })

  test("keeps the echo on the integration queue (no behaviour change)", async () => {
    await createZaloPersonalWebhookQueue().add("incomingMessageEcho", {
      type: "incomingMessageEcho",
      data: {},
    } as never)

    expect(rawAdd).toHaveBeenCalledTimes(1)
    expect(enqueue).not.toHaveBeenCalled()
  })
})
