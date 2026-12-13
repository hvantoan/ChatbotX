import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  generateAIReplyText,
  replyByAI,
} from "../src/integration/handlers/automated-response/replies"

// ---------------------------------------------------------------------------
// CB-80: per-provider-attempt timeout isolation and the cross-provider
// side-effect barrier.
//
// A fallback chain may only try the next provider while nothing has reached the
// customer and no irreversible tool has run. These tests pin both halves of
// that contract: each attempt gets its own abort signal and 30s/15s budget,
// and any committed side effect stops the chain.
// ---------------------------------------------------------------------------

// Hoisted: `vi.mock` factories run before module-level bindings exist.
const ATTEMPT_TIMEOUTS = vi.hoisted(() => ({
  firstChunkMs: 15_000,
  chunkMs: 15_000,
  stepMs: 15_000,
  totalMs: 30_000,
}))

const sendMessageAndWaitMock = vi.hoisted(() => vi.fn(async () => undefined))
const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const createAIProviderInstanceMock = vi.hoisted(() =>
  vi.fn(() => () => ({ type: "fake-model" })),
)
const getAIIntegrationInDBMock = vi.hoisted(() =>
  vi.fn(async () => ({ id: "integration-1", apiKey: "key" })),
)
const handoffExecuteMock = vi.hoisted(() => vi.fn(async () => undefined))
const processStreamingTextMock = vi.hoisted(() => vi.fn())
const findOpenaiCompatibleMock = vi.hoisted(() => vi.fn())

// Captures the toolset options `createReplyToolset` hands to `getAIToolset` so
// tests can invoke the system tools the AI SDK would call.
const capturedToolset = vi.hoisted(() => ({
  current: null as null | {
    onMcpToolCall?: (toolName: string) => void
    systemFunctionContextGetter?: () => Promise<{
      discardDataWrite?: () => void
      recordDataWrite?: () => void
      sendMessage: (text: string) => Promise<void>
      triggerFlow: (flowId: string) => Promise<void>
    }>
    systemToolExecutors?: Record<
      string,
      (args: Record<string, unknown>, context: unknown) => Promise<string>
    >
  },
}))

vi.mock("@inboxos.io/ai", () => ({
  aiProviders: { openai: "openai" },
  aiProviderAttemptTimeouts: ATTEMPT_TIMEOUTS,
  AI_PROVIDER_CHAIN_MAX_ATTEMPTS: 5,
  AI_PROVIDER_MAX_RETRIES: 3,
  AI_PROVIDER_RETRY_BACKOFF_MS: [5000, 30_000, 90_000],
  aiProviderChainTimeoutMs: 600_000,
  aiProviderRetryBudgetMs: 245_000,
  aiTimeouts: {
    aiTotal: 120_000,
    aiStep: 60_000,
    aiFirstChunk: 30_000,
    aiChunk: 30_000,
  },
  isInvalidApiKeyError: (error: unknown) =>
    (error as Error | undefined)?.message === "invalid api key",
  helpTexts: {
    richResponseFormat: "",
    unavailable: "Sorry, I cannot help right now.",
    fallbackLookup: "fallback",
  },
  processStreamingText: processStreamingTextMock,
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
  createOpenaiCompatibleModelInstance: vi.fn(),
  getAIIntegrationInDB: getAIIntegrationInDBMock,
  // The real `getAIToolset` returns a promise and `createReplyToolset` chains
  // `.then()` on it, so the stand-in must resolve asynchronously too.
  getAIToolset: vi.fn((options: typeof capturedToolset.current) => {
    capturedToolset.current = options
    return Promise.resolve({
      tools: {},
      cleanup: undefined,
      webSearchOmitReason: undefined,
    })
  }),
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
  // CB-77: the retry loop re-reads the conversation and the AI pause state
  // between attempts.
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

vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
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
  }
})

vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: handoffExecuteMock },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("@inboxos.io/event-bus", () => ({
  emit: vi.fn(async () => undefined),
}))

vi.mock("../src/integration/handlers/contact", () => ({
  attachTagsByNames: vi.fn(async () => undefined),
  detachTagsByNames: vi.fn(async () => undefined),
}))

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/document-reader",
  () => ({ createDocumentReaderExecutor: vi.fn(() => vi.fn()) }),
)
vi.mock(
  "../src/integration/handlers/automated-response/system-tools/image-reader",
  () => ({ createImageReaderExecutor: vi.fn(() => vi.fn()) }),
)
vi.mock(
  "../src/integration/handlers/automated-response/system-tools/url-reader",
  () => ({ createUrlReaderExecutor: vi.fn(() => vi.fn()) }),
)

function makeAIAgent(overrides?: Partial<AIAgentModel>): AIAgentModel {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Test Agent",
    prompt: "You are a helpful assistant.",
    messages: [],
    isDefault: false,
    isRichResponse: false,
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
  defaultReplyFrequency: "allTime",
  // CB-77: the chain really waits 5s/30s/90s in production; these tests assert
  // what happens around that wait, not the wait itself.
  retrySleep: async () => undefined,
} as const

const streamTextCalls = () =>
  vi.mocked(streamText).mock.calls.map(([options]) => options)

beforeEach(() => {
  vi.clearAllMocks()
  capturedToolset.current = null
  // `clearAllMocks` keeps implementations, and one test needs a provider that
  // always fails. Reset the two streaming mocks so that stays inside its test
  // and no queued one-shot response leaks into the next one.
  vi.mocked(streamText).mockReset()
  ;(
    vi.mocked(streamText).mockImplementation as unknown as (
      implementation: () => Promise<unknown>,
    ) => void
  )(async () => ({
    textStream: emptyAsyncIterable(),
    usage: Promise.resolve({ totalTokens: 0 }),
  }))
  processStreamingTextMock.mockReset()
  processStreamingTextMock.mockResolvedValue({ messageCount: 0, fullText: "" })
})

describe("replyByAI — per-attempt provider timeout", () => {
  test("gives every attempt its own abort signal and the 30s/15s budget", async () => {
    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    const calls = streamTextCalls()
    // Four attempts per provider (see the CB-77 retry suite), all timed out.
    expect(calls).toHaveLength(8)

    for (const options of calls) {
      expect(options.maxRetries).toBe(0)
      expect(options.timeout).toEqual(ATTEMPT_TIMEOUTS)
      expect(options.abortSignal).toBeDefined()
    }

    // Isolation: a provider that hangs must not have consumed the next
    // attempt's controller, including the other provider's retries.
    expect(new Set(calls.map((options) => options.abortSignal)).size).toBe(8)
  })

  test("stops at the chain cap so one turn cannot outlive the lock lease", async () => {
    const models = Array.from({ length: 7 }, (_, index) => ({
      provider: "openai" as const,
      model: `model-${index}`,
    }))
    // A permanent failure keeps this a test about the provider cap rather than
    // about the retry budget (CB-77 covers that).
    vi.mocked(streamText).mockRejectedValue(new Error("invalid api key"))

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ models: models as AIAgentModel["models"] }),
    })

    expect(streamTextCalls()).toHaveLength(5)
  })

  test("does not let disabled integrations crowd out an eligible backup", async () => {
    findOpenaiCompatibleMock.mockImplementation(
      async ({ id }: { id: string }) =>
        id === "working"
          ? { id, enabled: true, autoReply: true }
          : { id, enabled: false, autoReply: false },
    )
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "working backup answer",
    })

    const models = [
      ...Array.from({ length: 5 }, (_, index) => ({
        kind: "openaiCompatible" as const,
        integrationId: `disabled-${index}`,
        model: `disabled-model-${index}`,
      })),
      {
        kind: "openaiCompatible" as const,
        integrationId: "working",
        model: "working-model",
      },
    ]

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ models: models as AIAgentModel["models"] }),
    })

    expect(streamTextCalls()).toHaveLength(1)
  })

  test("retries the same provider when its stream cannot even be created", async () => {
    vi.mocked(streamText).mockRejectedValueOnce(new Error("connection refused"))
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "answer from the same provider's retry",
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(2)
    expect(turn.result?.responded).toBe(true)
    expect(turn.result?.modelId).toBe("gpt-4o")
  })
})

describe("replyByAI — cross-provider side-effect barrier", () => {
  test("does not fail over after a partial text delivery", async () => {
    processStreamingTextMock.mockImplementationOnce(
      async (
        _stream: unknown,
        onSegment: (segment: string, parts: string[]) => Promise<void>,
      ) => {
        await onSegment("first part", ["first part"])
        throw new Error("stream broke mid-answer")
      },
    )

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(sendMessageAndWaitMock).toHaveBeenCalledOnce()
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })

  test("does not fail over after triggerFlow enqueued a flow", async () => {
    processStreamingTextMock.mockImplementationOnce(async () => {
      const context =
        await capturedToolset.current?.systemFunctionContextGetter?.()
      await context?.triggerFlow("flow-1")
      throw new Error("stream broke")
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })

  test("does not fail over after connect_user_to_human handed off", async () => {
    processStreamingTextMock.mockImplementationOnce(async () => {
      const executor =
        capturedToolset.current?.systemToolExecutors?.connectUserToHuman
      await executor?.(
        { reason: "customer asked for a person" },
        {
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactId: "contact-1",
        },
      )
      throw new Error("stream broke")
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(handoffExecuteMock).toHaveBeenCalledOnce()
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })

  test("fails over after a read-only knowledge lookup times out", async () => {
    vi.mocked(streamText)
      .mockImplementationOnce((options) => {
        options.onStepEnd?.({
          content: [{ type: "tool-call" }],
          finishReason: "tool-calls",
          stepNumber: 0,
          toolCalls: [
            { toolCallId: "lookup-1", toolName: "search_knowledge_base" },
          ],
          toolResults: [],
        } as never)
        return {
          textStream: emptyAsyncIterable(),
          finishReason: Promise.reject(new Error("total timeout")),
        } as never
      })
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.resolve("stop"),
      } as never)
    processStreamingTextMock
      .mockResolvedValueOnce({ messageCount: 1, fullText: "truncated" })
      .mockResolvedValueOnce({ messageCount: 1, fullText: "complete answer" })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(2)
    expect(turn.result?.responded).toBe(true)
  })

  test("returns no response when the caller owns the fallback destination", async () => {
    vi.mocked(streamText).mockImplementationOnce((options) => {
      options.onStepEnd?.({
        content: [{ type: "tool-call" }],
        finishReason: "tool-calls",
        stepNumber: 0,
        toolCalls: [
          { toolCallId: "lookup-1", toolName: "search_knowledge_base" },
        ],
        toolResults: [],
      } as never)
      return {
        textStream: emptyAsyncIterable(),
        finishReason: Promise.reject(new Error("total timeout")),
      } as never
    })
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "truncated",
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent(),
      callerOwnsFallback: true,
    })

    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result).toBeNull()
    expect(turn.outcome).toBe("exhausted")
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
  })

  test("does not fail over after an MCP tool starts", async () => {
    processStreamingTextMock.mockImplementationOnce(() => {
      capturedToolset.current?.onMcpToolCall?.("crm_update_contact")
      return Promise.reject(new Error("stream broke"))
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })

  test("fails over when a custom function write is confirmed unchanged", async () => {
    processStreamingTextMock
      .mockImplementationOnce(async () => {
        const context =
          await capturedToolset.current?.systemFunctionContextGetter?.()
        context?.recordDataWrite?.()
        context?.discardDataWrite?.()
        throw new Error("stream broke")
      })
      .mockResolvedValueOnce({ messageCount: 1, fullText: "complete answer" })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(2)
    expect(turn.result?.responded).toBe(true)
  })

  test("does not fail over after a custom function wrote contact data", async () => {
    processStreamingTextMock.mockImplementationOnce(async () => {
      const context =
        await capturedToolset.current?.systemFunctionContextGetter?.()
      context?.recordDataWrite?.()
      throw new Error("stream broke")
    })

    const turn = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })
})

describe("generateAIReplyText — per-attempt provider timeout", () => {
  test("retries the same provider after a connection failure", async () => {
    vi.mocked(streamText).mockRejectedValueOnce(new Error("connection refused"))
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "answer from the provider's retry",
    })

    const result = await generateAIReplyText({
      conversation: baseProps.conversation,
      contactInbox: baseProps.contactInbox,
      messages: [],
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-4o" },
          { provider: "openai", model: "gpt-4.1" },
        ] as AIAgentModel["models"],
      }),
      providers: [
        { provider: "openai", model: "gpt-4o" },
        { provider: "openai", model: "gpt-4.1" },
      ] as never,
      retrySleep: baseProps.retrySleep,
    })

    const calls = streamTextCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0]?.abortSignal).not.toBe(calls[1]?.abortSignal)
    expect(calls[1]?.maxRetries).toBe(0)
    expect(calls[1]?.timeout).toEqual(ATTEMPT_TIMEOUTS)
    expect(result).toEqual({
      text: "answer from the provider's retry",
      provider: "openai",
      modelId: "gpt-4o",
    })
  })

  test("discards a timed-out partial stream and retries the provider", async () => {
    vi.mocked(streamText)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.reject(new Error("total timeout")),
      } as never)
      .mockResolvedValueOnce({
        textStream: emptyAsyncIterable(),
        finishReason: Promise.resolve("stop"),
      } as never)
    processStreamingTextMock
      .mockResolvedValueOnce({ messageCount: 1, fullText: "truncated" })
      .mockResolvedValueOnce({ messageCount: 1, fullText: "complete answer" })

    const result = await generateAIReplyText({
      conversation: baseProps.conversation,
      contactInbox: baseProps.contactInbox,
      messages: [],
      aiAgent: makeAIAgent(),
      providers: [
        { provider: "openai", model: "gpt-4o" },
        { provider: "openai", model: "gpt-4.1" },
      ] as never,
      retrySleep: baseProps.retrySleep,
    })

    expect(streamTextCalls()).toHaveLength(2)
    expect(result?.text).toBe("complete answer")
    expect(result?.modelId).toBe("gpt-4o")
  })
})
