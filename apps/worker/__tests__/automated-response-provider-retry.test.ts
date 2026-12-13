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
// CB-77: per-provider retry with the fixed 5s → 30s → 90s backoff.
//
// A transient failure now retries the SAME provider before the fallback list is
// spent, a permanent failure skips the backoff entirely, and a side effect or a
// conversation that stopped being the AI's to answer stops the chain between
// attempts. Sleeping is injected, so the whole suite runs in milliseconds.
// ---------------------------------------------------------------------------

const ATTEMPT_TIMEOUTS = vi.hoisted(() => ({
  firstChunkMs: 15_000,
  chunkMs: 15_000,
  stepMs: 15_000,
  totalMs: 30_000,
}))

const RETRY_BACKOFF_MS = vi.hoisted(() => [5000, 30_000, 90_000])

const sendMessageAndWaitMock = vi.hoisted(() => vi.fn(async () => undefined))
const sendMessageWithRenderMock = vi.hoisted(() => vi.fn(async () => undefined))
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
const findConversationMock = vi.hoisted(() => vi.fn())
const resolveAiPauseMock = vi.hoisted(() => vi.fn())
// Stands in for the real `isInvalidApiKeyError`: a 401/403/`API_KEY_INVALID`
// check this suite can trigger with a plain marker error.
const isInvalidApiKeyErrorMock = vi.hoisted(() =>
  vi.fn(
    (error: unknown) =>
      (error as Error | undefined)?.message === "invalid api key",
  ),
)

const capturedToolset = vi.hoisted(() => ({
  current: null as null | {
    systemFunctionContextGetter?: () => Promise<{
      sendMessage: (text: string) => Promise<void>
      triggerFlow: (flowId: string) => Promise<void>
    }>
  },
}))

// The rich-mode branch is covered by its own suite; here it only has to answer
// "null means unparseable JSON, so retry" without reaching a queue.
const handleRichAIReplyMock = vi.hoisted(() => vi.fn())

vi.mock("../src/integration/handlers/automated-response/rich-reply", () => ({
  handleRichAIReply: handleRichAIReplyMock,
}))

vi.mock("@inboxos.io/ai", () => ({
  aiProviders: { openai: "openai" },
  aiProviderAttemptTimeouts: ATTEMPT_TIMEOUTS,
  AI_PROVIDER_CHAIN_MAX_ATTEMPTS: 5,
  AI_PROVIDER_MAX_RETRIES: 3,
  AI_PROVIDER_RETRY_BACKOFF_MS: RETRY_BACKOFF_MS,
  aiProviderChainTimeoutMs: 600_000,
  aiProviderRetryBudgetMs: 245_000,
  aiTimeouts: {
    aiTotal: 120_000,
    aiStep: 60_000,
    aiFirstChunk: 30_000,
    aiChunk: 30_000,
  },
  helpTexts: {
    richResponseFormat: "",
    unavailable: "Sorry, I cannot help right now.",
    fallbackLookup: "fallback",
  },
  isInvalidApiKeyError: isInvalidApiKeyErrorMock,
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
  conversationService: { findByUncached: findConversationMock },
  aiPauseService: { resolve: resolveAiPauseMock },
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
  sendMessageWithRender: sendMessageWithRenderMock,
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

const TWO_PROVIDERS = [
  { provider: "openai", model: "gpt-4o" },
  { provider: "openai", model: "gpt-4.1" },
] as AIAgentModel["models"]

function makeProps(overrides?: {
  models?: AIAgentModel["models"]
  retrySleep?: (ms: number) => Promise<void>
  rich?: boolean
}) {
  return {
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
    aiAgent: makeAIAgent({
      models: overrides?.models ?? TWO_PROVIDERS,
      isRichResponse: overrides?.rich ?? false,
    }),
    retrySleep: overrides?.retrySleep,
  } as const
}

/** Records every backoff the chain waited and never actually waits. */
function sleepSpy() {
  const delays: number[] = []
  return {
    delays,
    sleep: (ms: number) => {
      delays.push(ms)
      return Promise.resolve()
    },
  }
}

const streamTextCalls = () =>
  vi.mocked(streamText).mock.calls.map(([options]) => options)

beforeEach(() => {
  vi.clearAllMocks()
  capturedToolset.current = null
  processStreamingTextMock.mockResolvedValue({ messageCount: 0, fullText: "" })
  findConversationMock.mockResolvedValue({
    id: "conv-1",
    workspaceId: "ws-1",
    botEnabled: true,
  })
  resolveAiPauseMock.mockResolvedValue({
    paused: false,
    reason: null,
    resumeAt: null,
    source: null,
  })
})

describe("replyByAI — per-provider retry", () => {
  test("retries provider 1 at 5s, 30s and 90s before failing over", async () => {
    const { delays, sleep } = sleepSpy()
    // Provider 1 answers nothing four times; the backup then answers.
    processStreamingTextMock
      .mockResolvedValueOnce({ messageCount: 0, fullText: "" })
      .mockResolvedValueOnce({ messageCount: 0, fullText: "" })
      .mockResolvedValueOnce({ messageCount: 0, fullText: "" })
      .mockResolvedValueOnce({ messageCount: 0, fullText: "" })
      .mockResolvedValueOnce({
        messageCount: 1,
        fullText: "answer from provider two",
      })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([5000, 30_000, 90_000])
    expect(streamTextCalls()).toHaveLength(5)
    expect(turn.outcome).toBe("responded")
    expect(turn.result?.modelId).toBe("gpt-4.1")
    expect(turn.result?.responded).toBe(true)
  })

  test("succeeds on provider 1's second attempt and never loads provider 2", async () => {
    const { delays, sleep } = sleepSpy()
    vi.mocked(streamText).mockRejectedValueOnce(new Error("fetch failed"))
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "answer from the first provider",
    })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([5000])
    expect(streamTextCalls()).toHaveLength(2)
    expect(turn.outcome).toBe("responded")
    expect(turn.result?.modelId).toBe("gpt-4o")
  })

  test("skips the whole backoff for an invalid API key", async () => {
    const { delays, sleep } = sleepSpy()
    vi.mocked(streamText).mockRejectedValueOnce(new Error("invalid api key"))
    processStreamingTextMock.mockResolvedValueOnce({
      messageCount: 1,
      fullText: "answer from the backup provider",
    })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([])
    expect(streamTextCalls()).toHaveLength(2)
    expect(turn.result?.modelId).toBe("gpt-4.1")
  })

  test("retries a broken rich JSON reply", async () => {
    const { delays, sleep } = sleepSpy()
    // Rich mode: the first response parses to nothing, the retry delivers.
    handleRichAIReplyMock.mockResolvedValueOnce(null).mockResolvedValueOnce({
      responded: true,
      provider: "openai",
      modelId: "gpt-4o",
      usedFallbackText: false,
      toolStats: {
        actionToolAvailable: false,
        actionToolCalled: false,
        steps: 1,
        toolCallsCount: 0,
        toolResultsCount: 0,
        toolErrorsCount: 0,
        toolNames: [],
        finishReasons: ["stop"],
      },
    })

    const turn = await replyByAI(
      makeProps({
        models: [
          { provider: "openai", model: "gpt-4o" },
        ] as AIAgentModel["models"],
        retrySleep: sleep,
        rich: true,
      }),
    )

    expect(delays).toEqual([5000])
    expect(handleRichAIReplyMock).toHaveBeenCalledTimes(2)
    expect(turn.outcome).toBe("responded")
  })

  test("does not retry after the sendMessage tool delivered text", async () => {
    const { delays, sleep } = sleepSpy()
    processStreamingTextMock.mockImplementationOnce(async () => {
      const context =
        await capturedToolset.current?.systemFunctionContextGetter?.()
      await context?.sendMessage("here is your answer")
      throw new Error("stream broke after the send")
    })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    // The second provider must not answer a question the customer already got
    // an answer to.
    expect(delays).toEqual([])
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
  })

  test("does not retry after a partial text delivery", async () => {
    const { delays, sleep } = sleepSpy()
    processStreamingTextMock.mockImplementationOnce(
      async (
        _stream: unknown,
        onSegment: (segment: string, parts: string[]) => Promise<void>,
      ) => {
        await onSegment("first part", ["first part"])
        throw new Error("stream broke mid-answer")
      },
    )

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([])
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result?.responded).toBe(true)
    expect(sendMessageAndWaitMock).toHaveBeenCalledOnce()
  })

  test("stops the retry when a human replied during the backoff", async () => {
    const { delays, sleep } = sleepSpy()
    resolveAiPauseMock.mockResolvedValue({
      paused: true,
      reason: "staff_reply",
      resumeAt: null,
      source: "conversation",
    })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([5000])
    // No second model call, and no local fallback either: the human owns it.
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result).toBeNull()
    expect(turn.outcome).toBe("pausedOrBotOff")
    expect(sendMessageWithRenderMock).not.toHaveBeenCalled()
  })

  test("stops the retry when the bot was switched off during the backoff", async () => {
    const { delays, sleep } = sleepSpy()
    findConversationMock.mockResolvedValue({
      id: "conv-1",
      workspaceId: "ws-1",
      botEnabled: false,
    })

    const turn = await replyByAI(makeProps({ retrySleep: sleep }))

    expect(delays).toEqual([5000])
    expect(streamTextCalls()).toHaveLength(1)
    expect(turn.result).toBeNull()
    expect(turn.outcome).toBe("pausedOrBotOff")
  })

  test("reports exhaustion, not a pause, when every provider fails while active", async () => {
    const { delays, sleep } = sleepSpy()

    const turn = await replyByAI(
      makeProps({
        models: [
          { provider: "openai", model: "gpt-4o" },
        ] as AIAgentModel["models"],
        retrySleep: sleep,
      }),
    )

    expect(delays).toEqual([5000, 30_000, 90_000])
    expect(streamTextCalls()).toHaveLength(4)
    expect(turn.result).toBeNull()
    expect(turn.outcome).toBe("exhausted")
  })
})

describe("generateAIReplyText — per-provider retry", () => {
  const generateProps = (retrySleep: (ms: number) => Promise<void>) => ({
    conversation: makeConversation(),
    contactInbox: makeProps().contactInbox,
    messages: [] as ModelMessage[],
    aiAgent: makeAIAgent(),
    providers: TWO_PROVIDERS as never,
    retrySleep,
  })

  test("retries the same provider before using the backup", async () => {
    const { delays, sleep } = sleepSpy()
    vi.mocked(streamText).mockRejectedValueOnce(new Error("fetch failed"))
    processStreamingTextMock.mockResolvedValueOnce({
      fullText: "answer from the first provider",
    })

    const generated = await generateAIReplyText(generateProps(sleep))

    expect(delays).toEqual([5000])
    expect(streamTextCalls()).toHaveLength(2)
    expect(generated).toEqual({
      text: "answer from the first provider",
      provider: "openai",
      modelId: "gpt-4o",
    })
  })

  test("skips the backoff for a permanent provider error", async () => {
    const { delays, sleep } = sleepSpy()
    vi.mocked(streamText).mockRejectedValueOnce(new Error("invalid api key"))
    processStreamingTextMock.mockResolvedValueOnce({
      fullText: "answer from the backup provider",
    })

    const generated = await generateAIReplyText(generateProps(sleep))

    expect(delays).toEqual([])
    expect(streamTextCalls()).toHaveLength(2)
    expect(generated?.modelId).toBe("gpt-4.1")
  })

  test("honours the caller's re-check and abandons a superseded retry", async () => {
    const { delays, sleep } = sleepSpy()
    const beforeProviderRetry = vi.fn(async () => ({
      abort: "paused" as const,
      detail: "already_drafted",
    }))

    const generated = await generateAIReplyText({
      ...generateProps(sleep),
      beforeProviderRetry,
    })

    expect(delays).toEqual([5000])
    expect(beforeProviderRetry).toHaveBeenCalledOnce()
    expect(streamTextCalls()).toHaveLength(1)
    expect(generated).toBeNull()
  })
})
