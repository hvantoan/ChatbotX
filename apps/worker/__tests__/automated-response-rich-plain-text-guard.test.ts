import type { SalesPromptProduct } from "@inboxos.io/business"
import type {
  AIAgentSalesProfile,
  ConversationSalesState,
} from "@inboxos.io/database/partials"
import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import type { LanguageModel } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { handleRichAIReply } from "../src/integration/handlers/automated-response/rich-reply"

// ---------------------------------------------------------------------------
// Mutable per-test state
// ---------------------------------------------------------------------------

const state = {
  fullText: "",
}

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const sendMessageAndWaitMock = vi.hoisted(() => vi.fn(async () => undefined))
const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const sendRichMessagesMock = vi.hoisted(() =>
  vi.fn(async () => ({ enqueued: 1, skipped: 0 })),
)
const executeRichActionsMock = vi.hoisted(() =>
  vi.fn(async () => ({ executed: 0, failed: [] })),
)
const evaluateSalesGuardMock = vi.hoisted(() => vi.fn())
const emitMock = vi.hoisted(() => vi.fn(async () => undefined))
const warnMock = vi.hoisted(() => vi.fn())

vi.mock("@inboxos.io/ai", () => ({
  processStreamingText: vi.fn(async () => ({
    fullText: state.fullText,
    messageCount: state.fullText ? 1 : 0,
  })),
}))

vi.mock("@inboxos.io/ai/server", () => ({
  aiContextService: { appendHistory: appendHistoryMock },
}))

vi.mock("@inboxos.io/event-bus", () => ({ emit: emitMock }))

vi.mock("@inboxos.io/utils", () => ({ createId: () => "generated-id" }))

vi.mock("universal-error-normalizer", () => ({
  normalizeError: (error: unknown) => error,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: warnMock, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
}))

vi.mock("../src/integration/handlers/rich-response/message-sender", () => ({
  sendRichMessages: sendRichMessagesMock,
}))

vi.mock("../src/integration/handlers/rich-response/action-executor", () => ({
  executeRichActions: executeRichActionsMock,
}))

vi.mock("../src/integration/handlers/automated-response/sales-guard", () => ({
  evaluateSalesGuard: evaluateSalesGuardMock,
  extractRichResponseTexts: () => "",
  resolveSalesHandoffMessage: () => "Handoff message",
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const conversation = {
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
  channel: "webchat",
  status: "open",
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as ConversationModel

const contactInbox = {
  id: "contact-inbox-1",
  contactId: "contact-1",
  inboxId: "inbox-1",
  channel: "webchat",
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as ContactInboxModel

const aiAgent = {
  id: "agent-1",
  workspaceId: "ws-1",
  name: "Test Agent",
  prompt: "You are a helpful assistant.",
  messages: [],
  isDefault: false,
  isRichResponse: true,
  tools: [],
  webSearchAuthorizedDomains: [],
  models: [{ provider: "openai", model: "gpt-4o" }],
  temperature: 0.7,
  maxOutputTokens: 1000,
  actionPrompt: null,
  actionRules: [],
  salesProfile: null,
  salesProfileVersion: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as AIAgentModel

const props = {
  conversation,
  contactInbox,
  channel: "webchat",
  messages: [],
  aiAgent,
  triggerMessageId: "msg-trigger-1",
  fileOnlyTrigger: false,
  defaultReplyFrequency: "allTime",
} as Parameters<typeof handleRichAIReply>[0]["props"]

const salesProfile = {
  enabled: true,
  tone: "friendly",
  role: "sales",
  objective: "close the deal",
  targetProducts: [],
  forbiddenTopics: [],
  offTopicLimit: 3,
  handoverOnHumanRequest: true,
  handoffMessage: "Handoff message",
  handoffTriggers: "",
} as AIAgentSalesProfile

const salesState = {
  stage: "discover",
  profileVersion: 0,
} as ConversationSalesState

const salesGuardContext = {
  profile: salesProfile,
  products: [] as SalesPromptProduct[],
  salesState,
  model: { modelId: "gpt-4o" } as unknown as LanguageModel,
  systemPrompt: "sales prompt",
  handoffTracker: { executed: false },
}

function callHandler(
  finishReason: PromiseLike<unknown> = Promise.resolve("stop"),
) {
  return handleRichAIReply({
    props,
    textStream: (async function* emptyStream() {
      // The mocked processStreamingText supplies the buffered text.
    })(),
    finishReason,
    chain: {
      directSendTracker: { sent: false, sentText: "" },
      handoffToolTracker: { executed: false },
      triggerFlowCalled: false,
      sentPartCount: 0,
      executedRuleIds: new Set<string>(),
      richMessagesSent: 0,
      richActionsExecuted: 0,
      dataWrites: 0,
      mcpToolCalls: 0,
    },
    provider: "openai",
    modelId: "gpt-4o",
    startTime: Date.now(),
    buildToolStats: () => ({
      actionToolAvailable: false,
      actionToolCalled: false,
      steps: 0,
      toolCallsCount: 0,
      toolResultsCount: 0,
      toolErrorsCount: 0,
      toolNames: [],
      finishReasons: [],
    }),
    salesGuardContext,
  })
}

describe("handleRichAIReply — plain text and unusable JSON", () => {
  beforeEach(() => {
    state.fullText = ""
    sendMessageAndWaitMock.mockClear()
    appendHistoryMock.mockClear()
    sendRichMessagesMock.mockClear()
    executeRichActionsMock.mockClear()
    evaluateSalesGuardMock.mockClear()
    emitMock.mockClear()
    warnMock.mockClear()
    evaluateSalesGuardMock.mockResolvedValue({
      outcome: "rewritten",
      finalText: "Guarded reply",
    })
  })

  test("plain text is routed through the sales guard when a sales profile is active", async () => {
    state.fullText = "  I can help you with that!  "

    const result = await callHandler()

    expect(evaluateSalesGuardMock).toHaveBeenCalledOnce()
    expect(evaluateSalesGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        candidateText: "I can help you with that!",
      }),
    )
    expect(sendMessageAndWaitMock).toHaveBeenCalledWith(
      "conv-1",
      "Guarded reply",
    )
    // The raw model text never reaches the customer when the guard rewrites it.
    expect(sendMessageAndWaitMock).not.toHaveBeenCalledWith(
      "conv-1",
      "I can help you with that!",
    )
    expect(result?.responded).toBe(true)
  })

  test("plain text without a sales profile is sent as-is", async () => {
    state.fullText = "I can help you with that!"

    const result = await handleRichAIReply({
      props,
      textStream: (async function* emptyStream() {
        // The mocked processStreamingText supplies the buffered text.
      })(),
      finishReason: Promise.resolve("stop"),
      chain: {
        directSendTracker: { sent: false, sentText: "" },
        handoffToolTracker: { executed: false },
        triggerFlowCalled: false,
        sentPartCount: 0,
        executedRuleIds: new Set<string>(),
        richMessagesSent: 0,
        richActionsExecuted: 0,
        dataWrites: 0,
        mcpToolCalls: 0,
      },
      provider: "openai",
      modelId: "gpt-4o",
      startTime: Date.now(),
      buildToolStats: () => ({
        actionToolAvailable: false,
        actionToolCalled: false,
        steps: 0,
        toolCallsCount: 0,
        toolResultsCount: 0,
        toolErrorsCount: 0,
        toolNames: [],
        finishReasons: [],
      }),
    })

    expect(evaluateSalesGuardMock).not.toHaveBeenCalled()
    expect(sendMessageAndWaitMock).toHaveBeenCalledWith(
      "conv-1",
      "I can help you with that!",
      expect.any(Object),
    )
    expect(result?.responded).toBe(true)
  })

  test("truncated JSON is a retryable failure, not a message and not a guard call", async () => {
    state.fullText =
      '{"messages":[{"message":{"text":"Hello"}}],"actions":[{"action":"add_tag","tag_name":"le'

    const result = await callHandler()

    expect(result).toBeNull()
    expect(evaluateSalesGuardMock).not.toHaveBeenCalled()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    expect(emitMock).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_json", truncated: false }),
      "[rich-response] invalid AI rich response",
    )
  })

  test("a length-capped stream is rejected even when the text looks complete", async () => {
    state.fullText =
      '{"messages":[{"message":{"text":"Hello"}}],"actions":[{"action":"add_tag","tag_name":"lead"}]}'

    const result = await callHandler(Promise.resolve("length"))

    expect(result).toBeNull()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_json", truncated: true }),
      "[rich-response] invalid AI rich response",
    )
  })

  test("a schema-invalid document returns null without sending anything", async () => {
    state.fullText = '{"messages":[],"actions":[]}'

    const result = await callHandler()

    expect(result).toBeNull()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "schema_error" }),
      "[rich-response] invalid AI rich response",
    )
  })
})
