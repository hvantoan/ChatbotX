import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { replyByAI } from "../src/integration/handlers/automated-response/replies"

// ---------------------------------------------------------------------------
// Mutable per-test state
// ---------------------------------------------------------------------------

const state = {
  aiResponseText: "",
}

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const sendMessageAndWaitMock = vi.hoisted(() => vi.fn(async () => undefined))
const sendRichMessagesMock = vi.hoisted(() =>
  vi.fn(async () => ({ enqueued: 1, skipped: 0 })),
)
const executeRichActionsMock = vi.hoisted(() =>
  vi.fn(async () => ({ executed: 0, failed: [] })),
)
const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const createAIProviderInstanceMock = vi.hoisted(() =>
  vi.fn(() => () => ({ type: "fake-model" })),
)
const createOpenaiCompatibleModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "openai-compatible-model" })),
)
const getAIIntegrationInDBMock = vi.hoisted(() =>
  vi.fn(async () => ({
    id: "integration-1",
    apiKey: "key",
  })),
)
const findOpenaiCompatibleMock = vi.hoisted(() => vi.fn())
const emitMock = vi.hoisted(() => vi.fn(async () => undefined))
const warnMock = vi.hoisted(() => vi.fn())
const errorMock = vi.hoisted(() => vi.fn())
const richResponseFormatMock = vi.hoisted(() =>
  [
    "RICH RESPONSE FORMAT (REQUIRED):",
    "Output must be exactly one JSON object",
    "Do not repeat message text, summaries, explanations, or confirmations outside the JSON object",
    "Never answer with plain text in rich-response mode",
    "Quick reply example for an option-selection question",
    "Delay example as a complete response",
    '{"messages":[{"message":{"text":"First"}},3,{"message":{"text":"Second after 3s"}}],"actions":[]}',
    '"quick_replies"',
    'keep "actions": [] unless the user explicitly selected an option',
    "Do NOT use WhatsApp-native interactive/list/catalog/location payloads",
  ].join("\n"),
)

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@inboxos.io/ai", () => ({
  // Per-provider-attempt budgets (packages/ai/src/constants). Mirrored here so
  // the mocked module stays a faithful stand-in for the real module.
  aiProviderAttemptTimeouts: {
    firstChunkMs: 15_000,
    chunkMs: 15_000,
    stepMs: 15_000,
    totalMs: 30_000,
  },
  AI_PROVIDER_CHAIN_MAX_ATTEMPTS: 5,
  AI_PROVIDER_MAX_RETRIES: 3,
  AI_PROVIDER_RETRY_BACKOFF_MS: [5000, 30_000, 90_000],
  aiProviderChainTimeoutMs: 600_000,
  aiProviderRetryBudgetMs: 245_000,
  isInvalidApiKeyError: () => false,

  aiProviders: { openai: "openai" },
  aiTimeouts: {
    aiTotal: 30_000,
    aiStep: 10_000,
    aiFirstChunk: 5000,
    aiChunk: 5000,
  },
  helpTexts: {
    richResponseFormat: richResponseFormatMock,
    unavailable: "Sorry, I cannot help right now.",
  },
  processStreamingText: vi.fn(async () => ({
    fullText: state.aiResponseText,
    messageCount: state.aiResponseText ? 1 : 0,
  })),
  systemFunctionNames: {
    webSearch: "webSearch",
    connectUserToHuman: "connectUserToHuman",
    documentReader: "documentReader",
    imageReader: "imageReader",
    urlReader: "urlReader",
  },
  toolPrefixes: { enum: { sys: "sys", file: "file", fn: "fn", mcp: "mcp" } },
  toFinalStepTextStream: vi.fn((stream: unknown) => stream),
  toStepSeparatedTextStream: vi.fn((stream: unknown) => stream),
  appendFabricationGuard: (p: string) => p,
  appendHandoffPolicy: (p: string) => p,
  appendKnowledgeBaseGuard: (p: string) => p,
  appendToolOutputGuard: (p: string) => p,
  appendUnavailableWebSearchPolicy: (p: string) => p,
}))

vi.mock("@inboxos.io/ai/server", () => ({
  aiContextService: { appendHistory: appendHistoryMock },
  appendAIAgentActionToolProtocol: (p: string) => p,
  appendFabricationGuard: (p: string) => p,
  appendHandoffPolicy: (p: string) => p,
  appendKnowledgeBaseGuard: (p: string) => p,
  appendToolOutputGuard: (p: string) => p,
  appendUnavailableWebSearchPolicy: (p: string) => p,
  createAIProviderInstance: createAIProviderInstanceMock,
  createOpenaiCompatibleModelInstance: createOpenaiCompatibleModelInstanceMock,
  getAIIntegrationInDB: getAIIntegrationInDBMock,
  getAIToolset: vi.fn(async () => ({
    tools: {},
    cleanup: undefined,
    webSearchOmitReason: undefined,
  })),
  McpClient: vi.fn(),
  normalizeAuthorizedWebSearchDomains: vi.fn(() => []),
  normalizeMcpContent: vi.fn((c: unknown) => c),
}))

vi.mock("@inboxos.io/business", () => ({
  aiProviderHealthService: {
    filterUsable: vi.fn(
      async (input: { providers: unknown[] }) => input.providers,
    ),
    recordSuccess: vi.fn(async () => undefined),
    recordFailure: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
  },
  // CB-77: between provider retries the chain re-reads the conversation and
  // the AI pause state. This suite keeps both "still ours".
  conversationService: {
    findByUncached: vi.fn(async () => ({
      id: "conv-1",
      workspaceId: "ws-1",
      botEnabled: true,
    })),
  },
  aiPauseService: {
    resolve: vi.fn(async () => ({
      paused: false,
      reason: null,
      resumeAt: null,
      source: null,
    })),
  },
  // replyByAI resolves the model list through the workspace AI defaults first
  // (replies.ts → aiDefaultsService.resolveModels). The agents in these tests
  // always carry their own non-empty list, so mirror `resolveModelList`:
  // override wins, then the caller's fallback.
  aiDefaultsService: {
    resolveModels: vi.fn(
      async (input: {
        override?: { model: string; provider: string }[] | null
        fallback?: { model: string; provider: string }[] | null
      }) => (input.override?.length ? input.override : (input.fallback ?? [])),
    ),
  },
  integrationOpenaiCompatibleService: {
    findByWorkspaceIdAndId: findOpenaiCompatibleMock,
  },
}))

async function* emptyAsyncIterable() {
  // intentionally empty — fake textStream for tests
}

vi.mock("ai", () => ({
  streamText: vi.fn(async () => ({
    textStream: emptyAsyncIterable(),
    usage: Promise.resolve({ totalTokens: 0 }),
  })),
  isStepCount: vi.fn(() => () => false),
}))

vi.mock(
  "../src/integration/handlers/automated-response/replies",
  (importOriginal) => importOriginal(),
)

vi.mock("../src/integration/handlers/rich-response/message-sender", () => ({
  sendRichMessages: sendRichMessagesMock,
}))

vi.mock("../src/integration/handlers/rich-response/action-executor", () => ({
  executeRichActions: executeRichActionsMock,
}))

vi.mock("../src/integration/handlers/rich-response", (importOriginal) =>
  importOriginal(),
)

vi.mock("../../utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/integration/handlers/automated-response/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
}))

vi.mock("@inboxos.io/variables", () => ({
  contactVariableService: {
    getAll: vi.fn(async () => []),
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("@inboxos.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@inboxos.io/worker-config")>()
  return {
    ...actual,
    integrationQueue: { add: vi.fn(async () => undefined) },
    chatQueue: { add: vi.fn(async () => undefined) },
  }
})

vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: vi.fn(async () => undefined) },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: warnMock, error: errorMock, info: vi.fn(), debug: vi.fn() },
}))

vi.mock("@inboxos.io/event-bus", () => ({
  emit: emitMock,
}))

vi.mock("../src/integration/handlers/contact", () => ({
  attachTagsByNames: vi.fn(async () => undefined),
  detachTagsByNames: vi.fn(async () => undefined),
}))

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/document-reader",
  () => ({
    createDocumentReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/image-reader",
  () => ({
    createImageReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/url-reader",
  () => ({
    createUrlReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function makeAIAgent(overrides?: Partial<AIAgentModel>): AIAgentModel {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Test Agent",
    prompt: "You are a helpful assistant.",
    messages: [],
    isDefault: false,
    isRichResponse: true,
    tools: [],
    webSearchAuthorizedDomains: [],
    models: [{ provider: "openai", model: "gpt-4o" }] as AIAgentModel["models"],
    temperature: 0.7,
    maxOutputTokens: 1000,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AIAgentModel
}

function makeConversation(
  overrides?: Partial<ConversationModel>,
): ConversationModel {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    channel: "webchat",
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ConversationModel
}

const baseProps = {
  conversation: makeConversation(),
  contactInbox: {
    id: "inbox-1",
    contactId: "contact-1",
    inboxId: "channel-inbox-1",
    channel: "webchat",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ContactInboxModel,
  channel: "webchat",
  messages: [] as ModelMessage[],
  fileOnlyTrigger: false,
  triggerMessageId: "msg-trigger-1",
  retrySleep: async () => undefined,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("replyByAI — rich mode routing", () => {
  beforeEach(() => {
    state.aiResponseText = ""
    createAIProviderInstanceMock.mockClear()
    createOpenaiCompatibleModelInstanceMock.mockClear()
    getAIIntegrationInDBMock.mockClear()
    getAIIntegrationInDBMock.mockResolvedValue({
      id: "integration-1",
      apiKey: "key",
    })
    findOpenaiCompatibleMock.mockClear()
    findOpenaiCompatibleMock.mockResolvedValue({
      id: "dynamic-1",
      autoReply: true,
      enabled: true,
      baseURL: "http://127.0.0.1:1234/v1",
      preset: "lmstudio",
      name: "Local",
    })
    sendMessageAndWaitMock.mockClear()
    sendRichMessagesMock.mockClear().mockResolvedValue({
      enqueued: 1,
      skipped: 0,
    })
    executeRichActionsMock.mockClear()
    appendHistoryMock.mockClear()
    emitMock.mockClear()
    warnMock.mockClear()
    vi.mocked(streamText).mockClear()
  })

  test("rich mode appends strict JSON contract with quick reply example", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [{ message: { text: "Hello!" } }],
      actions: [],
    })

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    const systemPrompt = vi.mocked(streamText).mock.calls[0]?.[0].instructions

    expect(systemPrompt).toContain("RICH RESPONSE FORMAT (REQUIRED)")
    expect(systemPrompt).toContain("Output must be exactly one JSON object")
    expect(systemPrompt).toContain(
      "Do not repeat message text, summaries, explanations, or confirmations outside the JSON object",
    )
    expect(systemPrompt).toContain(
      "Never answer with plain text in rich-response mode",
    )
    expect(systemPrompt).toContain(
      "Quick reply example for an option-selection question",
    )
    expect(systemPrompt).toContain("Delay example as a complete response")
    expect(systemPrompt).toContain(
      '{"messages":[{"message":{"text":"First"}},3,{"message":{"text":"Second after 3s"}}],"actions":[]}',
    )
    expect(systemPrompt).toContain('"quick_replies"')
    expect(systemPrompt).toContain(
      'keep "actions": [] unless the user explicitly selected an option',
    )
    expect(systemPrompt?.trim()).toContain(
      "Do NOT use WhatsApp-native interactive/list/catalog/location payloads",
    )
  })

  test("valid JSON response → sendRichMessages + executeRichActions called, responded: true", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [{ message: { text: "Hello!" } }],
      actions: [{ action: "add_tag", tag_name: "lead" }],
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result?.responded).toBe(true)
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).toHaveBeenCalledWith(
      expect.any(Array),
      expect.any(Object),
      expect.objectContaining({
        conversationId: baseProps.conversation.id,
        messageId: baseProps.triggerMessageId,
        responseType: "ai_agent",
        workspaceId: baseProps.conversation.workspaceId,
      }),
    )
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).toHaveBeenCalledOnce()
  })

  test("plain_text AI response → sendMessageAndWait called, responded: true", async () => {
    state.aiResponseText = "I can help you with that!"

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result?.responded).toBe(true)
    expect(sendMessageAndWaitMock).toHaveBeenCalledWith(
      "conv-1",
      "I can help you with that!",
      expect.objectContaining({
        messageId: baseProps.triggerMessageId,
        responseType: "ai_agent",
        workspaceId: baseProps.conversation.workspaceId,
      }),
    )
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).toHaveBeenCalledOnce()
  })

  test("schema_error JSON response → null returned, no messages sent", async () => {
    // Valid JSON but wrong schema (missing messages AND actions)
    state.aiResponseText = JSON.stringify({ unrelated_key: "value" })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result).toBeNull()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    // A retryable attempt must not report a failure event for the customer
    // message: the caller still tries the next provider (CB-77).
    expect(emitMock).not.toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({ eventType: "message:bot_received" }),
    )
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "schema_error", truncated: false }),
      "[rich-response] invalid AI rich response",
    )
  })

  test("truncated JSON response → no messages/actions sent, attempt retried on the same provider", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const truncatedText =
      '{"messages":[{"message":{"text":"Hello"}}],"actions":[{"action":"add_tag","tag_name":"le'
    const completeRichText = JSON.stringify({
      messages: [{ message: { text: "Complete answer" } }],
      actions: [],
    })
    vi.mocked(processStreamingText)
      .mockResolvedValueOnce({
        fullText: truncatedText,
        messageCount: 1,
      } as never)
      .mockResolvedValueOnce({
        fullText: completeRichText,
        messageCount: 1,
      } as never)

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: true,
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    // The truncated action must never execute; the parsed answer from the
    // retry does. CB-77 retries this provider before touching the backup.
    expect(streamText).toHaveBeenCalledTimes(2)
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(executeRichActionsMock).toHaveBeenCalledWith([], expect.any(Object))
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(turn.result?.modelId).toBe("gpt-4o")
  })

  test("length-capped rich response is rejected and the retry answers", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const completeRichText = JSON.stringify({
      messages: [{ message: { text: "Complete answer" } }],
      actions: [],
    })
    vi.mocked(processStreamingText)
      .mockResolvedValueOnce({
        fullText: completeRichText.slice(0, 20),
        messageCount: 1,
      } as never)
      .mockResolvedValueOnce({
        fullText: completeRichText,
        messageCount: 1,
      } as never)
    vi.mocked(streamText)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.resolve("length"),
      } as never)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.resolve("stop"),
      } as never)

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: true,
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamText).toHaveBeenCalledTimes(2)
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_json", truncated: true }),
      "[rich-response] invalid AI rich response",
    )
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(turn.result?.modelId).toBe("gpt-4o")
  })

  test("missing triggerMessageId → rich mode disabled warning logged", async () => {
    state.aiResponseText = "Some streaming response"

    await replyByAI({
      ...baseProps,
      triggerMessageId: undefined,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "missing_rich_response_execution_id" }),
      expect.any(String),
    )
  })

  test("isRichResponse=false → normal streaming path, rich modules not called", async () => {
    state.aiResponseText = "Plain streaming text"

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: false }),
    })

    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
  })

  test("valid JSON actions-only response → sendRichMessages not called, executeRichActions called", async () => {
    state.aiResponseText = JSON.stringify({
      actions: [{ action: "add_tag", tag_name: "hot-lead" }],
    })
    executeRichActionsMock.mockResolvedValueOnce({ executed: 1, failed: [] })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result?.responded).toBe(true)
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(emitMock).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        eventType: "message:bot_received",
        hasResponse: true,
        messageId: baseProps.triggerMessageId,
        result: "success",
        routeType: "agent",
        channel: "webchat",
        inboxId: "channel-inbox-1",
      }),
    )
  })

  test("valid JSON messages skipped with no actions → null returned for fallback", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [
        {
          message: {
            text: "This message cannot be converted for the channel.",
          },
        },
      ],
      actions: [],
    })
    // Every retry must reproduce "nothing sendable": CB-77 retries an attempt
    // that reached no customer.
    sendRichMessagesMock.mockResolvedValue({ enqueued: 0, skipped: 1 })
    executeRichActionsMock.mockResolvedValue({ executed: 0, failed: [] })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result).toBeNull()
    expect(turn.outcome).toBe("exhausted")
    // First attempt plus the three CB-77 retries.
    expect(sendRichMessagesMock).toHaveBeenCalledTimes(4)
    expect(executeRichActionsMock).toHaveBeenCalledTimes(4)
    expect(appendHistoryMock).not.toHaveBeenCalled()
  })

  test("actions-only response with no executed actions → null returned for fallback", async () => {
    state.aiResponseText = JSON.stringify({
      actions: [{ action: "send_flow", flow_id: "missing-flow" }],
    })
    executeRichActionsMock.mockResolvedValueOnce({
      executed: 0,
      failed: [{ action: "send_flow", reason: "Flow not found" }],
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(turn.result).toBeNull()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        executionId: baseProps.triggerMessageId,
      }),
      "[rich-response] action-only response failed without sending messages",
    )
  })

  test("empty plain_text response → no message sent, null returned", async () => {
    state.aiResponseText = "   " // whitespace only, not a valid JSON

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    // whitespace-only text: parseRichResponse returns plain_text but text.trim() is empty
    // → no sendMessageAndWait, falls through to null
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(turn.result).toBeNull()
  })

  test("discards a timed-out partial rich response and retries the provider", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const completeRichText = JSON.stringify({
      messages: [{ message: { text: "Complete answer" } }],
      actions: [],
    })
    vi.mocked(processStreamingText)
      .mockResolvedValueOnce({
        fullText: "truncated plain text",
        messageCount: 1,
      } as never)
      .mockResolvedValueOnce({
        fullText: completeRichText,
        messageCount: 1,
      } as never)
    vi.mocked(streamText)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.reject(new Error("total timeout")),
      } as never)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.resolve("stop"),
      } as never)

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: true,
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamText).toHaveBeenCalledTimes(2)
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(turn.result?.modelId).toBe("gpt-4o")
  })
})

describe("replyByAI — OpenAI-compatible provider routing", () => {
  beforeEach(() => {
    state.aiResponseText = ""
    createAIProviderInstanceMock.mockClear()
    createOpenaiCompatibleModelInstanceMock.mockClear()
    getAIIntegrationInDBMock.mockClear()
    getAIIntegrationInDBMock.mockResolvedValue({
      id: "integration-1",
      apiKey: "key",
    })
    findOpenaiCompatibleMock.mockClear()
    findOpenaiCompatibleMock.mockResolvedValue({
      id: "dynamic-1",
      autoReply: true,
      enabled: true,
      baseURL: "http://127.0.0.1:1234/v1",
      preset: "lmstudio",
      name: "Local",
    })
    appendHistoryMock.mockClear()
    vi.mocked(streamText).mockClear()
  })

  test("runs an enabled auto-reply OpenAI-compatible provider", async () => {
    state.aiResponseText = "Hello from compatible"

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
    })

    expect(turn.result?.provider).toBe("openaiCompatible")
    expect(findOpenaiCompatibleMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "dynamic-1",
    })
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledWith({
      integration: expect.objectContaining({ id: "dynamic-1" }),
      modelId: "local-model",
    })
    expect(getAIIntegrationInDBMock).not.toHaveBeenCalled()
    expect(streamText).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { type: "openai-compatible-model" },
      }),
    )
  })

  test("uses OpenAI-compatible provider even when autoReply is false as long as it is enabled", async () => {
    state.aiResponseText = "Hello from OpenAI-compatible"
    findOpenaiCompatibleMock.mockResolvedValueOnce({
      id: "dynamic-1",
      autoReply: false,
      enabled: true,
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
          { provider: "openai", model: "gpt-4o" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(turn.result?.provider).toBe("openaiCompatible")
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledTimes(1)
  })

  test("skips OpenAI-compatible provider when disabled and falls back to native provider", async () => {
    state.aiResponseText = "Hello from native"
    findOpenaiCompatibleMock.mockResolvedValueOnce({
      id: "dynamic-1",
      autoReply: true,
      enabled: false,
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
          { provider: "openai", model: "gpt-4o" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(turn.result?.provider).toBe("openai")
    expect(createOpenaiCompatibleModelInstanceMock).not.toHaveBeenCalled()
    expect(getAIIntegrationInDBMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(createAIProviderInstanceMock).toHaveBeenCalled()
  })

  test("keeps native provider priority when native provider appears first", async () => {
    state.aiResponseText = "Hello from native"

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          { provider: "openai", model: "gpt-4o" },
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
    })

    expect(turn.result?.provider).toBe("openai")
    expect(findOpenaiCompatibleMock).not.toHaveBeenCalled()
    expect(createOpenaiCompatibleModelInstanceMock).not.toHaveBeenCalled()
    expect(createAIProviderInstanceMock).toHaveBeenCalled()
  })
})
