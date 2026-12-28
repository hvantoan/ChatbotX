import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// CB-78 — the one resolver every exhausted AI turn goes through. Both AI call
// sites (automated-response/index.ts and global-router.ts) delegate here, so
// this suite pins the ordering (Default Reply first), the one-shot handoff
// guard, the customer copy, and the internal `ai_error` notice.
// ---------------------------------------------------------------------------

const {
  mockCreateOrUpdate,
  mockEmit,
  mockFindByUncached,
  mockFindFlow,
  mockHandoffExecute,
  mockIntegrationQueueAdd,
  mockQueueMessageCreatedEvent,
  mockRelease,
  mockResolvePause,
  mockSendMessageAndWait,
  mockTryAcquire,
} = vi.hoisted(() => ({
  mockCreateOrUpdate: vi.fn(),
  mockEmit: vi.fn(),
  mockFindByUncached: vi.fn(),
  mockFindFlow: vi.fn(),
  mockHandoffExecute: vi.fn(),
  mockIntegrationQueueAdd: vi.fn(),
  mockQueueMessageCreatedEvent: vi.fn(),
  mockRelease: vi.fn(),
  mockResolvePause: vi.fn(),
  mockSendMessageAndWait: vi.fn(),
  mockTryAcquire: vi.fn(),
}))

vi.mock("@inboxos.io/business", () => ({
  conversationService: { findByUncached: mockFindByUncached },
  aiPauseService: { resolve: mockResolvePause },
  flowService: { findBy: mockFindFlow },
  defaultReplyThrottleService: {
    tryAcquire: mockTryAcquire,
    release: mockRelease,
  },
  messageService: { createOrUpdate: mockCreateOrUpdate },
  queueMessageCreatedEvent: mockQueueMessageCreatedEvent,
}))

vi.mock("@inboxos.io/event-bus", () => ({ emit: mockEmit }))

vi.mock("@inboxos.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook",
}))

vi.mock("@inboxos.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@inboxos.io/worker-config")>()
  return {
    ...actual,
    integrationQueue: { add: mockIntegrationQueueAdd },
  }
})

// The helper only reads `generateText`/`Output` through the sales guard; no
// model is ever called on this path.
vi.mock("ai", () => ({
  generateText: vi.fn(),
  Output: { object: vi.fn(), text: vi.fn() },
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: mockSendMessageAndWait,
  sendMessageWithRender: vi.fn(),
}))

vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: mockHandoffExecute },
}))

const {
  AI_FALLBACK_ACTIVITY_TYPE,
  aiFallbackReasonCodes,
  resolveAiFallbackActivityText,
  resolveAiFallbackCustomerMessage,
  handleExhaustedAiTurn,
} = await import(
  "../src/integration/handlers/automated-response/fallback-handoff"
)

const VI_FALLBACK =
  "Dạ, bên mình đã nhận được tin nhắn và sẽ phản hồi anh/chị ngay ạ."
const EN_FALLBACK =
  "Thanks for your message — our team will get back to you shortly."
// The waiting message must never name the bot/AI or an internal system error.
const SELF_DISCLOSURE_RE = /\b(bot|ai)\b/

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
  channel: "webchat",
  status: "open",
  botEnabled: true,
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as ConversationModel

const contactInbox = {
  id: "inbox-1",
  contactId: "contact-1",
  inboxId: "channel-inbox-1",
  channel: "webchat",
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as ContactInboxModel

const baseInput = () => ({
  contactId: "contact-1",
  contactInbox,
  conversation,
  defaultReplyFlowId: null as string | null,
  defaultReplyFrequency: "allTime" as const,
  language: "vi",
  salesProfile: null,
  startTime: Date.now() - 1000,
  triggerMessageCreatedAt: new Date(),
  triggerMessageId: "msg-trigger-1",
  workspaceId: "ws-1",
})

/** A schema-valid sales profile; the copy under test is only `handoffMessage`. */
const salesProfile = (
  overrides: Partial<NonNullable<AIAgentModel["salesProfile"]>> = {},
): AIAgentModel["salesProfile"] =>
  ({
    enabled: true,
    forbiddenTopics: [],
    handoffMessage: "Em kiểm tra lại rồi báo anh/chị ngay ạ",
    handoffTriggers: "",
    handoverOnHumanRequest: true,
    objective: "",
    offTopicLimit: 3,
    role: "",
    targetProducts: [],
    tone: "",
    ...overrides,
  }) as AIAgentModel["salesProfile"]

beforeEach(() => {
  vi.clearAllMocks()
  mockFindByUncached.mockResolvedValue({ ...conversation, botEnabled: true })
  mockResolvePause.mockResolvedValue({
    paused: false,
    reason: null,
    resumeAt: null,
    source: null,
  })
  mockFindFlow.mockResolvedValue({
    active: true,
    currentVersionId: "version-1",
    id: "flow-1",
  })
  mockTryAcquire.mockResolvedValue({
    claimId: "claim-1",
    remainingSeconds: 3600,
    result: "acquired",
  })
  mockIntegrationQueueAdd.mockResolvedValue(undefined)
  mockSendMessageAndWait.mockResolvedValue(undefined)
  mockQueueMessageCreatedEvent.mockResolvedValue(undefined)
  mockEmit.mockResolvedValue(undefined)
  mockHandoffExecute.mockResolvedValue({ status: "handedOff" })
  mockCreateOrUpdate.mockResolvedValue({
    isNew: true,
    message: { id: "msg-activity-1" },
  })
})

describe("resolveAiFallbackCustomerMessage", () => {
  test("falls back to the localized default and never names the bot or a system error", () => {
    expect(resolveAiFallbackCustomerMessage({ language: "vi" })).toBe(
      VI_FALLBACK,
    )
    expect(resolveAiFallbackCustomerMessage({ language: "en-US" })).toBe(
      EN_FALLBACK,
    )
    // An unknown or missing workspace language keeps the platform default.
    expect(resolveAiFallbackCustomerMessage({ language: null })).toBe(
      VI_FALLBACK,
    )
    expect(resolveAiFallbackCustomerMessage({ language: "ja" })).toBe(
      VI_FALLBACK,
    )

    for (const copy of [VI_FALLBACK, EN_FALLBACK]) {
      expect(copy.toLowerCase()).not.toMatch(SELF_DISCLOSURE_RE)
      expect(copy).not.toContain("lỗi hệ thống")
    }
  })

  test("an enabled sales profile answers in its own voice", () => {
    expect(
      resolveAiFallbackCustomerMessage({
        language: "en",
        salesProfile: salesProfile(),
      }),
    ).toBe("Em kiểm tra lại rồi báo anh/chị ngay ạ")
  })

  test("a disabled or unparseable sales profile keeps the localized default", () => {
    expect(
      resolveAiFallbackCustomerMessage({
        language: "en",
        salesProfile: salesProfile({ enabled: false }),
      }),
    ).toBe(EN_FALLBACK)
    expect(
      resolveAiFallbackCustomerMessage({
        language: "en",
        salesProfile: { nonsense: true } as never,
      }),
    ).toBe(EN_FALLBACK)
  })
})

describe("handleExhaustedAiTurn", () => {
  test("customer send keeps failing after the handoff: retries, still writes the notice, does not throw", async () => {
    for (let i = 0; i < 3; i++) {
      mockSendMessageAndWait.mockRejectedValueOnce(new Error("redis down"))
    }

    await expect(handleExhaustedAiTurn(baseInput())).resolves.toBe(
      "fallbackSent",
    )

    expect(mockHandoffExecute).toHaveBeenCalledTimes(1)
    expect(mockSendMessageAndWait).toHaveBeenCalledTimes(3)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockEmit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({ hasResponse: false }),
    )
  })

  test("customer send fails once then succeeds: one delivered message", async () => {
    mockSendMessageAndWait.mockRejectedValueOnce(new Error("blip"))

    await handleExhaustedAiTurn(baseInput())

    expect(mockSendMessageAndWait).toHaveBeenCalledTimes(2)
    expect(mockEmit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({ hasResponse: true }),
    )
  })

  test("no Default Reply configured: hands off once, sends one fallback, writes one ai_error notice", async () => {
    await expect(handleExhaustedAiTurn(baseInput())).resolves.toBe(
      "fallbackSent",
    )

    expect(mockHandoffExecute).toHaveBeenCalledTimes(1)
    expect(mockHandoffExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact-1",
        conversationId: "conv-1",
        reason: "ai_all_retries_failed",
        reopenUnansweredHumanReplyWindow: true,
        source: "automated_response",
        workspaceId: "ws-1",
      }),
    )

    expect(mockSendMessageAndWait).toHaveBeenCalledTimes(1)
    expect(mockSendMessageAndWait).toHaveBeenCalledWith(
      "conv-1",
      VI_FALLBACK,
      expect.objectContaining({
        aiProvider: "none",
        messageId: "msg-trigger-1",
        responseType: "ai_agent",
        workspaceId: "ws-1",
      }),
    )

    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        contactInboxId: "inbox-1",
        contentAttributes: {
          reasonCode: "ai_error",
          type: AI_FALLBACK_ACTIVITY_TYPE,
        },
        contentType: "text",
        conversationId: "conv-1",
        createdAt: expect.any(Date),
        messageType: "activity",
        senderId: null,
        senderType: "system",
        sourceId: "ai-error-handoff:msg-trigger-1",
        text: "AI gặp lỗi nên đã chuyển hội thoại cho nhân viên",
        workspaceId: "ws-1",
      }),
    )
    expect(mockQueueMessageCreatedEvent).toHaveBeenCalledTimes(1)

    // One dashboard event for this trigger message, marked as answered.
    expect(mockEmit).toHaveBeenCalledTimes(1)
    expect(mockEmit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        eventType: "message:bot_received",
        hasResponse: true,
        messageId: "msg-trigger-1",
        result: "fallback",
        metadata: expect.objectContaining({
          fallbackReason: "ai_all_retries_failed",
        }),
      }),
    )
  })

  test("a Default Reply flow that actually ran owns the reply", async () => {
    await expect(
      handleExhaustedAiTurn({ ...baseInput(), defaultReplyFlowId: "flow-1" }),
    ).resolves.toBe("defaultReplyTriggered")

    expect(mockIntegrationQueueAdd).toHaveBeenCalledTimes(1)
    expect(mockHandoffExecute).not.toHaveBeenCalled()
    expect(mockSendMessageAndWait).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalled()
  })

  test("a throttled Default Reply escalates to the handoff fallback", async () => {
    mockTryAcquire.mockResolvedValue({ result: "denied" })

    await expect(
      handleExhaustedAiTurn({ ...baseInput(), defaultReplyFlowId: "flow-1" }),
    ).resolves.toBe("fallbackSent")

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    expect(mockHandoffExecute).toHaveBeenCalledTimes(1)
    expect(mockSendMessageAndWait).toHaveBeenCalledTimes(1)
    expect(mockCreateOrUpdate).toHaveBeenCalledTimes(1)
  })

  test("a concurrent worker that already flipped botEnabled sends nothing twice", async () => {
    mockHandoffExecute.mockResolvedValue({ status: "alreadyHandedOff" })

    await expect(handleExhaustedAiTurn(baseInput())).resolves.toBe(
      "alreadyHandedOff",
    )

    expect(mockSendMessageAndWait).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
    expect(mockQueueMessageCreatedEvent).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalled()
  })

  test("a human reply or AI pause during the retries wins the turn", async () => {
    mockResolvePause.mockResolvedValue({
      paused: true,
      reason: "staff_reply",
      resumeAt: null,
      source: "conversation",
    })

    await expect(handleExhaustedAiTurn(baseInput())).resolves.toBe(
      "stillOwnedByAI",
    )

    expect(mockFindFlow).not.toHaveBeenCalled()
    expect(mockHandoffExecute).not.toHaveBeenCalled()
    expect(mockSendMessageAndWait).not.toHaveBeenCalled()
    expect(mockCreateOrUpdate).not.toHaveBeenCalled()
  })

  test("a bot switched off during the retries wins the turn", async () => {
    mockFindByUncached.mockResolvedValue({ ...conversation, botEnabled: false })

    await expect(handleExhaustedAiTurn(baseInput())).resolves.toBe(
      "stillOwnedByAI",
    )

    expect(mockHandoffExecute).not.toHaveBeenCalled()
    expect(mockSendMessageAndWait).not.toHaveBeenCalled()
  })

  test("uses the English copy for an English workspace", async () => {
    await handleExhaustedAiTurn({ ...baseInput(), language: "en" })

    expect(mockSendMessageAndWait).toHaveBeenCalledWith(
      "conv-1",
      EN_FALLBACK,
      expect.anything(),
    )
    expect(mockCreateOrUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "AI hit an error, so this conversation was handed to your team",
      }),
    )
  })

  test("a redelivered job does not republish an existing activity row", async () => {
    mockCreateOrUpdate.mockResolvedValue({
      isNew: false,
      message: { id: "msg-activity-1" },
    })

    await handleExhaustedAiTurn(baseInput())

    expect(mockQueueMessageCreatedEvent).not.toHaveBeenCalled()
  })

  test("supports all CB-86 reason codes with en/vi copy", () => {
    expect(aiFallbackReasonCodes).toEqual([
      "ai_error",
      "no_ai_agent",
      "unsupported_message",
      "stopped_mid_retry",
    ])
    for (const code of aiFallbackReasonCodes) {
      expect(resolveAiFallbackActivityText("en", code).length).toBeGreaterThan(
        10,
      )
      expect(resolveAiFallbackActivityText("vi", code).length).toBeGreaterThan(
        10,
      )
    }
    expect(resolveAiFallbackActivityText("en")).toBe(
      "AI hit an error, so this conversation was handed to your team",
    )
  })
})
