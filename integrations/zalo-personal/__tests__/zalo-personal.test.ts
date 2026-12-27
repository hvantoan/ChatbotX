import { createHmac } from "node:crypto"
import { stepTypes } from "@inboxos.io/flow-config"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  receiveMessage,
  toContactSourceId,
} from "../src/handlers/message/incoming-message"
import {
  resolveTargetThread,
  sendFlowStep,
  sendMessage,
} from "../src/handlers/message/outgoing-message"
import {
  shouldProcessGroupMessage,
  webhookHandler,
} from "../src/handlers/webhook"
import { gatewayClient } from "../src/lib/gateway-client"
import { logger } from "../src/lib/logger"
import type { ZaloPersonalWebhookPayload } from "../src/schema"

const basePayload: ZaloPersonalWebhookPayload = {
  zaloUid: "99999",
  integrationId: "int-1",
  threadId: "thread-1",
  threadType: "user",
  senderId: "sender-1",
  senderName: "Alice",
  messageId: "msg-1",
  text: "Xin chao",
  attachments: [],
  isMentionedMe: false,
  isSelf: false,
  timestamp: 1_700_000_000_000,
}

describe("shouldProcessGroupMessage", () => {
  test("always allows 1-1 user messages", () => {
    expect(shouldProcessGroupMessage(basePayload, { mode: "disabled" })).toBe(
      true,
    )
  })

  test("enforces group reply modes", () => {
    const groupPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-1",
      isMentionedMe: false,
    }
    expect(shouldProcessGroupMessage(groupPayload, { mode: "all" })).toBe(true)
    expect(shouldProcessGroupMessage(groupPayload, { mode: "disabled" })).toBe(
      false,
    )
    expect(shouldProcessGroupMessage(groupPayload, { mode: "mentions" })).toBe(
      false,
    )
    expect(
      shouldProcessGroupMessage(
        { ...groupPayload, isMentionedMe: true },
        { mode: "mentions" },
      ),
    ).toBe(true)
    expect(
      shouldProcessGroupMessage(groupPayload, {
        mode: "allowlist",
        allowedGroupIds: ["grp-2"],
      }),
    ).toBe(false)
    expect(
      shouldProcessGroupMessage(groupPayload, {
        mode: "allowlist",
        allowedGroupIds: ["grp-1"],
      }),
    ).toBe(true)
  })
})

describe("webhookHandler", () => {
  test("verifies HMAC signature and queues incomingMessage", async () => {
    const secret = "test-webhook-secret-123456"
    const body = JSON.stringify(basePayload)
    const sig = createHmac("sha256", secret).update(body).digest("hex")
    const addMock = vi.fn().mockResolvedValue(undefined)

    const req = new Request("https://example.com/webhook", {
      method: "POST",
      headers: { "X-Zalo-Personal-Signature": sig },
      body,
    })

    const result = await webhookHandler({
      req,
      config: {
        zaloUid: "99999",
        webhookSecret: secret,
      },
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: basePayload,
      },
    })
  })

  test("rejects invalid signature", async () => {
    const req = new Request("https://example.com/webhook", {
      method: "POST",
      headers: { "X-Zalo-Personal-Signature": "bad-sig" },
      body: JSON.stringify(basePayload),
    })

    await expect(
      webhookHandler({
        req,
        config: {
          zaloUid: "99999",
          webhookSecret: "test-webhook-secret-123456",
        },
      }),
    ).rejects.toThrow("Invalid webhook signature")
  })
})

describe("receiveMessage and resolveTargetThread", () => {
  test("maps 1-1 and group threadIds cleanly", async () => {
    expect(toContactSourceId("user", "u-1")).toBe("u-1")
    expect(toContactSourceId("group", "g-1")).toBe("group:g-1")
    expect(resolveTargetThread("u-1")).toEqual({
      threadId: "u-1",
      threadType: "user",
    })
    expect(resolveTargetThread("group:g-1")).toEqual({
      threadId: "g-1",
      threadType: "group",
    })

    const groupReceived = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          threadType: "group",
          threadId: "g-1",
        },
      },
    })

    expect(groupReceived.contact.sourceId).toBe("group:g-1")
    expect(groupReceived.message.text).toBe("[Alice] Xin chao")
    expect(groupReceived.message.contentAttributes).toEqual({
      zaloGroup: {
        sender: {
          uid: "sender-1",
          name: "Alice",
          isSelf: false,
          kind: "member",
        },
        mentions: [],
      },
    })
  })

  test("stores group sender and UTF-16 mention offsets in contentAttributes", async () => {
    const rawText = "Chào @Minh 🎉 @All"
    const rawMentions = [
      { uid: "member-2", pos: 5, len: 5, type: 1 },
      { uid: "-1", pos: 14, len: 4, type: 0 },
      { uid: "99999", pos: 0, len: 2, type: 0 },
      { uid: "bad", pos: -1, len: 2, type: 0 },
      { uid: "bad2", pos: 100, len: 2, type: 0 },
    ]
    const received = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          threadType: "group",
          threadId: "g-1",
          senderId: "member-1",
          senderName: "Bob",
          senderAvatar: "http://a/bob",
          text: rawText,
          mentions: rawMentions,
        },
      },
    })

    expect(received.message.text).toBe(`[Bob] ${rawText}`)
    const attrs = received.message.contentAttributes as {
      zaloGroup: {
        sender: { uid: string; name: string; avatar?: string; kind: string }
        mentions: Array<{
          uid: string
          pos: number
          len: number
          isAll: boolean
          isMe: boolean
        }>
      }
    }
    expect(attrs.zaloGroup.sender).toEqual({
      uid: "member-1",
      name: "Bob",
      avatar: "http://a/bob",
      isSelf: false,
      kind: "member",
    })
    const storedText = received.message.text as string
    const prefixLength = "[Bob] ".length
    expect(attrs.zaloGroup.mentions).toEqual([
      {
        uid: "member-2",
        pos: 5 + prefixLength,
        len: 5,
        isAll: false,
        isMe: false,
      },
      { uid: "-1", pos: 14 + prefixLength, len: 4, isAll: true, isMe: false },
      {
        uid: "99999",
        pos: 0 + prefixLength,
        len: 2,
        isAll: false,
        isMe: true,
      },
    ])
    for (const mention of attrs.zaloGroup.mentions) {
      expect(Number.isInteger(mention.pos)).toBe(true)
      expect(
        storedText.slice(mention.pos, mention.pos + mention.len).length,
      ).toBe(mention.len)
    }
    expect(
      storedText.slice(
        attrs.zaloGroup.mentions[0].pos,
        attrs.zaloGroup.mentions[0].pos + 5,
      ),
    ).toBe("@Minh")
  })

  test("marks system and self group senders and leaves 1-1 payloads unchanged", async () => {
    const systemReceived = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          threadType: "group",
          threadId: "g-1",
          senderId: "0",
          senderName: "System",
          isSelf: false,
          text: "Minh vua vao nhom",
        },
      },
    })
    expect(
      (
        systemReceived.message.contentAttributes as {
          zaloGroup: { sender: { kind: string } }
        }
      ).zaloGroup.sender.kind,
    ).toBe("system")

    const selfReceived = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          threadType: "group",
          threadId: "g-1",
          senderId: "99999",
          senderName: "Owner",
          isSelf: true,
          text: "hello",
        },
      },
    })
    expect(
      (
        selfReceived.message.contentAttributes as {
          zaloGroup: { sender: { kind: string; isSelf: boolean } }
        }
      ).zaloGroup.sender,
    ).toMatchObject({ kind: "self", isSelf: true })

    const directReceived = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: basePayload,
      },
    })
    expect(directReceived.message.text).toBe("Xin chao")
    expect(directReceived.message.contentAttributes).toBeUndefined()
  })
})

describe("outgoing-message", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test("sends message and flow step via gatewayClient", async () => {
    const sendSpy = vi
      .spyOn(gatewayClient, "sendMessage")
      .mockResolvedValue({ messageIds: ["m-1"] })

    const res = await sendMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        contact: { sourceId: "group:g-1" } as never,
        message: { contentType: "text", text: "Hello group" } as never,
      },
    } as never)

    expect(res).toEqual({ messageIds: ["m-1"], sentCount: 1 })
    expect(sendSpy).toHaveBeenCalledWith({
      zaloUid: "99999",
      threadId: "g-1",
      threadType: "group",
      text: "Hello group",
    })

    await sendFlowStep({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        contact: { sourceId: "u-1" } as never,
        step: {
          id: "s-1",
          stepType: stepTypes.enum.sendText,
          text: "Hi user",
        } as never,
      },
    } as never)

    expect(sendSpy).toHaveBeenCalledWith({
      zaloUid: "99999",
      threadId: "u-1",
      threadType: "user",
      text: "Hi user",
    })
  })
})

describe("history sync", () => {
  test("webhookHandler queues incomingMessageEcho for self history sync and bypasses group reply filter", async () => {
    const secret = "test-webhook-secret-123456"
    const historyPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-99",
      isSelf: true,
      isHistorySync: true,
      threadName: "VIP Group",
    }
    const body = JSON.stringify(historyPayload)
    const sig = createHmac("sha256", secret).update(body).digest("hex")
    const addMock = vi.fn().mockResolvedValue(undefined)

    const req = new Request("https://example.com/webhook", {
      method: "POST",
      headers: { "X-Zalo-Personal-Signature": sig },
      body,
    })

    const result = await webhookHandler({
      req,
      config: {
        zaloUid: "99999",
        webhookSecret: secret,
      },
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith("incomingMessageEcho", {
      type: "incomingMessageEcho",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: historyPayload,
      },
    })
  })

  test("receiveMessage maps history sync metadata, outgoing direction, occurredAt, and store-only markers", async () => {
    const res = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          isSelf: true,
          isHistorySync: true,
          threadName: "Alice Nguyen",
          threadAvatar: "https://example.com/alice.jpg",
          timestamp: 1_700_000_000_000,
        },
      },
    })

    expect(res.message?.messageType).toBe("outgoing")
    expect(res.contact).toEqual({
      sourceId: "thread-1",
      firstName: "Alice Nguyen",
      avatar: "https://example.com/alice.jpg",
    })
    expect(res.occurredAt).toEqual(new Date(1_700_000_000_000))
    expect(res.suppressAutomation).toBe(true)
    expect(res.isHistoryIngest).toBe(true)
  })
})

describe("live self messages", () => {
  const secret = "test-webhook-secret-123456"

  const signedRequest = (payload: ZaloPersonalWebhookPayload) => {
    const body = JSON.stringify(payload)
    const sig = createHmac("sha256", secret).update(body).digest("hex")
    return new Request("https://example.com/webhook", {
      method: "POST",
      headers: { "X-Zalo-Personal-Signature": sig },
      body,
    })
  }

  test("a self message from another device is queued as an echo, not dropped", async () => {
    const liveSelf: ZaloPersonalWebhookPayload = {
      ...basePayload,
      isSelf: true,
    }
    const addMock = vi.fn().mockResolvedValue(undefined)

    const result = await webhookHandler({
      req: signedRequest(liveSelf),
      config: { zaloUid: "99999", webhookSecret: secret },
      queue: { add: addMock } as never,
    })

    expect(result).toBe("ok")
    expect(addMock).toHaveBeenCalledWith("incomingMessageEcho", {
      type: "incomingMessageEcho",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: liveSelf,
      },
    })
  })

  test("a self message in a group is stored even when group replies are disabled", async () => {
    const liveSelfGroup: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-7",
      isSelf: true,
    }
    const addMock = vi.fn().mockResolvedValue(undefined)

    await webhookHandler({
      req: signedRequest(liveSelfGroup),
      config: {
        zaloUid: "99999",
        webhookSecret: secret,
      },
      queue: { add: addMock } as never,
    })

    expect(addMock).toHaveBeenCalledWith(
      "incomingMessageEcho",
      expect.objectContaining({
        data: expect.objectContaining({ payload: liveSelfGroup }),
      }),
    )
  })

  test("a contact's group message is always enqueued by webhookHandler", async () => {
    const groupPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-7",
    }
    const addMock = vi.fn().mockResolvedValue(undefined)

    await webhookHandler({
      req: signedRequest(groupPayload),
      config: {
        zaloUid: "99999",
        webhookSecret: secret,
      },
      queue: { add: addMock } as never,
    })

    expect(addMock).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
  })

  test("receiveMessage suppresses automation quietly for group messages outside groupReplyConfig without dropping them", async () => {
    const groupPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-7",
      isMentionedMe: false,
    }

    const disabledRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "disabled" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(disabledRes.contact.sourceId).toBe("group:grp-7")
    expect(disabledRes.suppressAutomation).toBe(true)
    expect(disabledRes.isQuietDelivery).toBe(true)
    expect(disabledRes.isHistoryIngest).toBeUndefined()

    const unmentionedRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "mentions" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(unmentionedRes.suppressAutomation).toBe(true)
    expect(unmentionedRes.isQuietDelivery).toBe(true)

    const mentionedRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "mentions" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: { ...groupPayload, isMentionedMe: true },
      },
    })
    expect(mentionedRes.suppressAutomation).toBeUndefined()
    expect(mentionedRes.isQuietDelivery).toBeUndefined()

    const blockedAllowlistRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: {
          groupReplyConfig: { mode: "allowlist", allowedGroupIds: ["grp-2"] },
        },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(blockedAllowlistRes.suppressAutomation).toBe(true)
    expect(blockedAllowlistRes.isQuietDelivery).toBe(true)

    const allowedAllowlistRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: {
          groupReplyConfig: { mode: "allowlist", allowedGroupIds: ["grp-7"] },
        },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(allowedAllowlistRes.suppressAutomation).toBeUndefined()
    expect(allowedAllowlistRes.isQuietDelivery).toBeUndefined()

    const directRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "disabled" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: basePayload,
      },
    })
    expect(directRes.suppressAutomation).toBeUndefined()
    expect(directRes.isQuietDelivery).toBeUndefined()

    const nullConfigRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: null },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(nullConfigRes.suppressAutomation).toBeUndefined()
    expect(nullConfigRes.isQuietDelivery).toBeUndefined()

    const missingDetailRes = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: groupPayload,
      },
    })
    expect(missingDetailRes.suppressAutomation).toBeUndefined()
    expect(missingDetailRes.isQuietDelivery).toBeUndefined()
  })

  test("receiveMessage fails closed and warns on malformed groupReplyConfig", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined)
    const groupPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-7",
    }

    try {
      const unknownModeRes = await receiveMessage({
        ctx: {
          auth: { authType: "custom", zaloUid: "99999" },
          integrationDetail: { groupReplyConfig: { mode: "unknown_mode" } },
        } as never,
        data: {
          integrationType: "zalo_personal",
          integrationIdentifier: "99999",
          payload: groupPayload,
        },
      })
      expect(unknownModeRes.suppressAutomation).toBe(true)
      expect(unknownModeRes.isQuietDelivery).toBe(true)
      expect(warnSpy).toHaveBeenCalledTimes(1)

      const badIdsRes = await receiveMessage({
        ctx: {
          auth: { authType: "custom", zaloUid: "99999" },
          integrationDetail: {
            groupReplyConfig: { mode: "allowlist", allowedGroupIds: [123] },
          },
        } as never,
        data: {
          integrationType: "zalo_personal",
          integrationIdentifier: "99999",
          payload: groupPayload,
        },
      })
      expect(badIdsRes.suppressAutomation).toBe(true)
      expect(badIdsRes.isQuietDelivery).toBe(true)
      expect(warnSpy).toHaveBeenCalledTimes(2)

      const directWithBadConfigRes = await receiveMessage({
        ctx: {
          auth: { authType: "custom", zaloUid: "99999" },
          integrationDetail: { groupReplyConfig: { mode: "unknown_mode" } },
        } as never,
        data: {
          integrationType: "zalo_personal",
          integrationIdentifier: "99999",
          payload: basePayload,
        },
      })
      expect(directWithBadConfigRes.suppressAutomation).toBeUndefined()
      expect(directWithBadConfigRes.isQuietDelivery).toBeUndefined()
    } finally {
      warnSpy.mockRestore()
    }
  })

  test("receiveMessage keeps isHistorySync and isSelf flags separate from quiet delivery", async () => {
    const groupPayload: ZaloPersonalWebhookPayload = {
      ...basePayload,
      threadType: "group",
      threadId: "grp-7",
    }

    const historyRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "disabled" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: { ...groupPayload, isHistorySync: true },
      },
    })
    expect(historyRes.suppressAutomation).toBe(true)
    expect(historyRes.isHistoryIngest).toBe(true)
    expect(historyRes.isQuietDelivery).toBeUndefined()

    const selfRes = await receiveMessage({
      ctx: {
        auth: { authType: "custom", zaloUid: "99999" },
        integrationDetail: { groupReplyConfig: { mode: "all" } },
      } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: { ...groupPayload, isSelf: true },
      },
    })
    expect(selfRes.suppressAutomation).toBe(true)
    expect(selfRes.isHistoryIngest).toBeUndefined()
    expect(selfRes.isQuietDelivery).toBeUndefined()
  })

  test("receiveMessage maps a live self message to outgoing and store-only", async () => {
    const res = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          isSelf: true,
          threadName: "Alice Nguyen",
          timestamp: 1_700_000_000_000,
        },
      },
    })

    expect(res.message?.messageType).toBe("outgoing")
    expect(res.message?.sourceId).toBe("msg-1")
    expect(res.occurredAt).toEqual(new Date(1_700_000_000_000))
    expect(res.suppressAutomation).toBe(true)
    expect(res.isHistoryIngest).toBeUndefined()
    expect(res.contact.firstName).toBe("Alice Nguyen")
  })

  test("a self 1-1 message without a thread name never names the contact after the owner", async () => {
    const res = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          isSelf: true,
          senderName: "Chu Tai Khoan",
        },
      },
    })

    // `senderName` is the account owner on a self message, so it must not
    // become the contact's name; the thread id is the safe fallback.
    expect(res.contact.firstName).toBe("thread-1")
  })

  test("an echo of a ChatbotX send carries the sourceId that send recorded, so the row is not duplicated", async () => {
    const sendSpy = vi
      .spyOn(gatewayClient, "sendMessage")
      .mockResolvedValue({ messageIds: ["zalo-msg-42"] })

    const sent = await sendMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        contact: { sourceId: "thread-1" } as never,
        message: { contentType: "text", text: "Da gui" } as never,
      },
    } as never)

    // The worker stores Zalo's msgId as the outgoing row's `sourceId`.
    expect(sent.messageIds).toEqual(["zalo-msg-42"])

    const echo = await receiveMessage({
      ctx: { auth: { authType: "custom", zaloUid: "99999" } } as never,
      data: {
        integrationType: "zalo_personal",
        integrationIdentifier: "99999",
        payload: {
          ...basePayload,
          isSelf: true,
          messageId: "zalo-msg-42",
        },
      },
    })

    // Same `sourceId` ⇒ the message store's dedup index (conversationId,
    // sourceId) returns the existing row instead of inserting a second one
    // (see packages/database/__tests__/sharded-message-repository.test.ts,
    // "idempotent echo save").
    expect(echo.message?.sourceId).toBe(sent.messageIds[0])
    expect(echo.message?.messageType).toBe("outgoing")
    sendSpy.mockRestore()
  })
})
