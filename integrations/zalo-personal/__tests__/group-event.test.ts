import { createHmac } from "node:crypto"
import { describe, expect, test, vi } from "vitest"
import { webhookHandler } from "../src/handlers/webhook"
import { zaloPersonalGroupEventPayloadSchema } from "../src/schema"

const SECRET = "test-webhook-secret-group-events"
const ZALO_UID = "99999"

const sign = (body: string) =>
  createHmac("sha256", SECRET).update(body).digest("hex")

const post = (body: string, signature = sign(body)) =>
  new Request("https://example.com/webhook", {
    method: "POST",
    headers: { "X-Zalo-Personal-Signature": signature },
    body,
  })

const config = { zaloUid: ZALO_UID, webhookSecret: SECRET }

const joinEvent = {
  eventType: "group_event",
  zaloUid: ZALO_UID,
  integrationId: "int-1",
  type: "join",
  groupId: "g-1",
  groupName: "Nhóm A",
  updateMembers: [{ uid: "u-2", displayName: "Bob" }],
  time: 1_700_000_005_000,
}

const messagePayload = {
  zaloUid: ZALO_UID,
  integrationId: "int-1",
  threadId: "u-1",
  threadType: "user",
  senderId: "u-1",
  senderName: "Alice",
  messageId: "m-1",
  text: "hello",
  attachments: [],
  isMentionedMe: false,
  isSelf: false,
  timestamp: 1_700_000_000_000,
}

describe("group_event webhook routing", () => {
  test("verifies the signature and enqueues the dedicated job", async () => {
    const addMock = vi.fn().mockResolvedValue(undefined)
    const body = JSON.stringify(joinEvent)

    const result = await webhookHandler({
      req: post(body),
      config,
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith("zaloPersonalGroupEvent", {
      type: "zaloPersonalGroupEvent",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: ZALO_UID,
        payload: zaloPersonalGroupEventPayloadSchema.parse(joinEvent),
      },
    })
  })

  test("rejects a group event with a bad signature", async () => {
    await expect(
      webhookHandler({
        req: post(JSON.stringify(joinEvent), "bad-sig"),
        config,
        queue: { add: vi.fn() } as never,
      }),
    ).rejects.toThrow("Invalid webhook signature")
  })

  test("ignores a malformed group event with 200 so the gateway stops retrying", async () => {
    const addMock = vi.fn()
    const result = await webhookHandler({
      req: post(JSON.stringify({ eventType: "group_event", type: "join" })),
      config,
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).not.toHaveBeenCalled()
  })

  test("does not apply the group reply filter to membership events", async () => {
    const addMock = vi.fn().mockResolvedValue(undefined)
    const result = await webhookHandler({
      req: post(JSON.stringify(joinEvent)),
      config: {
        ...config,
        groupReplyConfig: { mode: "disabled" as const },
      },
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith(
      "zaloPersonalGroupEvent",
      expect.objectContaining({ type: "zaloPersonalGroupEvent" }),
    )
  })

  test("keeps the message payload backward compatible", async () => {
    const addMock = vi.fn().mockResolvedValue(undefined)
    const result = await webhookHandler({
      req: post(JSON.stringify(messagePayload)),
      config,
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: ZALO_UID,
        payload: messagePayload,
      },
    })
  })

  test("accepts an explicit eventType=message on a message payload", async () => {
    const addMock = vi.fn().mockResolvedValue(undefined)
    const result = await webhookHandler({
      req: post(JSON.stringify({ ...messagePayload, eventType: "message" })),
      config,
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({ type: "incomingMessage" }),
    )
  })
})
