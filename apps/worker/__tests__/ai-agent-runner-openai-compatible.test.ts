import { processStreamingText } from "@inboxos.io/ai"
import type {
  AIAgentModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = {
  aiResponseText: "Hello from AI",
}

const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const getAllVariablesMock = vi.hoisted(() => vi.fn(async () => []))
const createAIModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "native-model" })),
)
const createOpenaiCompatibleModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "openai-compatible-model" })),
)
const findAIIntegrationMock = vi.hoisted(() =>
  vi.fn(async () => ({ id: "native-integration" })),
)
const findOpenaiCompatibleMock = vi.hoisted(() => vi.fn())
const workerLoggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@inboxos.io/ai", () => ({
  // Per-provider-attempt budgets (packages/ai/src/constants). Mirrored here so
  // the mocked module stays a faithful stand-in for the real one.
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
  aiTimeouts: {
    aiTotal: 30_000,
    aiStep: 10_000,
    aiFirstChunk: 5000,
    aiChunk: 5000,
  },
  helpTexts: {
    fallbackLookup: "I found something, but cannot summarize it yet.",
    fileSearchDescription: "Search files",
    fileSearchQueryDescription: "Query",
    fileSearchNoResult: "No result",
    fileSearchFoundPrefix: "Found",
  },
  // Stands in for the 401/403/API_KEY_INVALID check the retry classifier makes.
  isInvalidApiKeyError: (error: unknown) =>
    (error as Error | undefined)?.message === "invalid api key",
  processStreamingText: vi.fn(async () => ({ fullText: state.aiResponseText })),
  toolPrefixes: { enum: { file: "file", fn: "fn", mcp: "mcp", sys: "sys" } },
  toStepSeparatedTextStream: vi.fn((stream: unknown) => stream),
}))

vi.mock("@inboxos.io/ai/server", () => ({
  aiContextService: { appendHistory: appendHistoryMock },
  aiIntegrationService: { findBy: findAIIntegrationMock },
  appendFabricationGuard: (prompt: string) => prompt,
  appendKnowledgeBaseGuard: (prompt: string) => prompt,
  appendToolOutputGuard: (prompt: string) => prompt,
  createAIModelInstance: createAIModelInstanceMock,
  createOpenaiCompatibleModelInstance: createOpenaiCompatibleModelInstanceMock,
  getAIToolset: vi.fn(async () => ({ tools: {}, cleanup: vi.fn() })),
  McpClient: vi.fn(),
  normalizeMcpContent: vi.fn((content: unknown) => content),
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
  // runAgentReply resolves the model list through the workspace AI defaults
  // first (shared/ai-agent-runner.ts → aiDefaultsService.resolveModels). The
  // agents in these tests always carry their own non-empty list, so mirror
  // `resolveModelList`: override wins, then the caller's fallback.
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

vi.mock("../src/lib/logger", () => ({ logger: workerLoggerMock }))

vi.mock("@inboxos.io/variables", () => ({
  contactVariableService: {
    getAll: getAllVariablesMock,
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("ai", () => ({
  streamText: vi.fn(async () => ({ textStream: [] })),
  isStepCount: vi.fn(() => () => false),
}))

const { runAIAgentRunner } = await import(
  "../src/integration/handlers/shared/ai-agent-runner"
)

function makeAIAgent(overrides?: Partial<AIAgentModel>): AIAgentModel {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Test Agent",
    prompt: "You are helpful.",
    messages: [],
    isDefault: false,
    isRichResponse: false,
    tools: [],
    webSearchAuthorizedDomains: [],
    models: [{ provider: "openai", model: "gpt-5.4-mini" }],
    temperature: 0.7,
    maxOutputTokens: 1000,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AIAgentModel
}

function makeConversation(): ConversationModel {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    channel: "webchat",
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ConversationModel
}

describe("AI agent runner OpenAI-compatible providers", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.aiResponseText = "Hello from AI"
    // `clearAllMocks` keeps implementations: reset the two streaming mocks so a
    // persistent failure installed by one test cannot turn the next one into a
    // real 5s+30s+90s backoff.
    vi.mocked(streamText).mockReset()
    vi.mocked(streamText).mockImplementation(
      async () => ({ textStream: [] }) as never,
    )
    vi.mocked(processStreamingText).mockReset()
    vi.mocked(processStreamingText).mockImplementation(
      async () => ({ fullText: state.aiResponseText }) as never,
    )
    findOpenaiCompatibleMock.mockResolvedValue({
      id: "dynamic-1",
      autoReply: false,
      enabled: true,
      baseURL: "http://localhost:1234/v1",
      preset: "lmstudio",
      name: "Local",
    })
  })

  test("runs a configured OpenAI-compatible provider row", async () => {
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(result?.provider).toBe("openaiCompatible")
    expect(findOpenaiCompatibleMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "dynamic-1",
    })
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledWith({
      integration: expect.objectContaining({ id: "dynamic-1" }),
      modelId: "local-model",
    })
    expect(streamText).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { type: "openai-compatible-model" },
      }),
    )
  })

  test("builds the prompt's variable context with the inbox sender of the running flow", async () => {
    await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      sentByUserId: "user-1",
    })

    expect(getAllVariablesMock).toHaveBeenCalledWith(
      expect.objectContaining({ sentByUserId: "user-1" }),
    )
  })

  test("runs a custom OpenAI-compatible provider row", async () => {
    findOpenaiCompatibleMock.mockResolvedValueOnce({
      id: "custom-1",
      autoReply: false,
      enabled: true,
      baseURL: "https://llm.wokushop.com/v1",
      preset: "custom",
      name: "Custom",
    })

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "custom-1",
            model: "gpt-4o-mini",
          },
        ] as AIAgentModel["models"],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(result?.provider).toBe("openaiCompatible")
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledWith({
      integration: expect.objectContaining({
        id: "custom-1",
        baseURL: "https://llm.wokushop.com/v1",
        preset: "custom",
      }),
      modelId: "gpt-4o-mini",
    })
  })

  test("runs a preferred OpenAI-compatible model without native provider filtering", async () => {
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [{ provider: "openai", model: "gpt-5.4-mini" }],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      preferredModel: {
        kind: "openaiCompatible",
        integrationId: "dynamic-1",
        model: "local-model",
      },
    })

    expect(result?.provider).toBe("openaiCompatible")
    expect(findOpenaiCompatibleMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "dynamic-1",
    })
    expect(createAIModelInstanceMock).not.toHaveBeenCalled()
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledWith({
      integration: expect.objectContaining({ id: "dynamic-1" }),
      modelId: "local-model",
    })
  })

  test("skips disabled dynamic providers and continues native fallback", async () => {
    findOpenaiCompatibleMock.mockResolvedValueOnce({
      id: "dynamic-1",
      enabled: false,
    })

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
          { provider: "openai", model: "gpt-5.4-mini" },
        ] as AIAgentModel["models"],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(result?.provider).toBe("openai")
    expect(createOpenaiCompatibleModelInstanceMock).not.toHaveBeenCalled()
    expect(createAIModelInstanceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai",
        modelId: "gpt-5.4-mini",
      }),
    )
  })

  test("logs only a v7 tool-error callback with its execution time", async () => {
    vi.mocked(streamText).mockImplementationOnce((options) => {
      options.onToolExecutionEnd?.({
        toolCall: { toolCallId: "call-1", toolName: "failing_tool" },
        toolExecutionMs: 42,
        toolOutput: {
          error: new Error("expected tool failure"),
          toolCallId: "call-1",
          toolName: "failing_tool",
          type: "tool-error",
        },
      })
      return { textStream: [] }
    })

    await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(workerLoggerMock.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        durationMs: 42,
        errorMessage: "expected tool failure",
        toolCallId: "call-1",
        toolName: "failing_tool",
      }),
      "[ai-agent-runner] tool execution failed",
    )
  })

  test("counts a v7 tool-error step part exactly once in toolStats", async () => {
    vi.mocked(streamText).mockImplementationOnce((options) => {
      options.onToolExecutionEnd?.({
        toolCall: { toolCallId: "call-1", toolName: "failing_tool" },
        toolExecutionMs: 42,
        toolOutput: {
          error: new Error("expected tool failure"),
          toolCallId: "call-1",
          toolName: "failing_tool",
          type: "tool-error",
        },
      } as never)
      options.onStepEnd?.({
        content: [{ type: "tool-call" }, { type: "tool-error" }],
        finishReason: "tool-calls",
        rawFinishReason: "tool_calls",
        stepNumber: 0,
        toolCalls: [{ toolCallId: "call-1", toolName: "failing_tool" }],
        toolResults: [],
      } as never)
      return { textStream: [] } as never
    })

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(result?.toolStats).toMatchObject({
      steps: 1,
      toolCallsCount: 1,
      toolErrorsCount: 1,
      toolNames: ["failing_tool"],
    })
  })

  test("bounds the wait for the first chunk of each step per provider attempt", async () => {
    await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(streamText).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        timeout: {
          firstChunkMs: 15_000,
          chunkMs: 15_000,
          stepMs: 15_000,
          totalMs: 30_000,
        },
      }),
    )
  })

  test("gives each provider attempt its own abort signal", async () => {
    // No provider answers, so the chain retries each of them once its budget is
    // spent (CB-77).
    state.aiResponseText = ""

    await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      contactInbox: {
        id: "inbox-1",
        contactId: "contact-1",
        inboxId: "channel-inbox-1",
        channel: "webchat",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never,
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      retrySleep: async () => undefined,
    })

    const signals = vi
      .mocked(streamText)
      .mock.calls.map(([options]) => options.abortSignal)

    // Four attempts per provider.
    expect(signals).toHaveLength(8)
    expect(signals.every((signal) => signal !== undefined)).toBe(true)
    expect(new Set(signals).size).toBe(8)
  })

  test("discards a timed-out partial stream and retries the provider", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    vi.mocked(processStreamingText)
      .mockResolvedValueOnce({ fullText: "truncated" } as never)
      .mockResolvedValueOnce({ fullText: "complete answer" } as never)
    vi.mocked(streamText)
      .mockResolvedValueOnce({
        textStream: [],
        finishReason: Promise.reject(new Error("total timeout")),
      } as never)
      .mockResolvedValueOnce({
        textStream: [],
        finishReason: Promise.resolve("stop"),
      } as never)

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      retrySleep: async () => undefined,
    })

    expect(streamText).toHaveBeenCalledTimes(2)
    expect(result?.fullText).toBe("complete answer")
    expect(result?.modelId).toBe("gpt-5.4-mini")
  })

  test("retries a transient provider failure before failing over", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const retrySleep = vi.fn(async () => undefined)
    vi.mocked(streamText).mockRejectedValueOnce(new Error("fetch failed"))
    vi.mocked(processStreamingText).mockResolvedValueOnce({
      fullText: "answer after the retry",
    } as never)

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      retrySleep,
    })

    expect(retrySleep.mock.calls).toEqual([[5000]])
    expect(streamText).toHaveBeenCalledTimes(2)
    expect(result?.fullText).toBe("answer after the retry")
    expect(result?.modelId).toBe("gpt-5.4-mini")
  })

  test("skips the backoff for a permanent provider failure", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const retrySleep = vi.fn(async () => undefined)
    vi.mocked(streamText).mockRejectedValueOnce(new Error("invalid api key"))
    vi.mocked(processStreamingText).mockResolvedValueOnce({
      fullText: "answer from the backup",
    } as never)

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      retrySleep,
    })

    expect(retrySleep).not.toHaveBeenCalled()
    expect(streamText).toHaveBeenCalledTimes(2)
    expect(result?.fullText).toBe("answer from the backup")
    expect(result?.modelId).toBe("gpt-5.4")
  })

  test("fails over after a read-only knowledge lookup times out", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    vi.mocked(processStreamingText)
      .mockResolvedValueOnce({ fullText: "truncated" } as never)
      .mockResolvedValueOnce({ fullText: "complete answer" } as never)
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
          textStream: [],
          finishReason: Promise.reject(new Error("total timeout")),
        } as never
      })
      .mockResolvedValueOnce({
        textStream: [],
        finishReason: Promise.resolve("stop"),
      } as never)

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(streamText).toHaveBeenCalledTimes(2)
    expect(result?.fullText).toBe("complete answer")
    expect(result?.usedFallbackText).toBe(false)
  })

  test("returns no generated output after a lookup when every attempt fails", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    // Every attempt (four per provider, CB-77) times out after a read-only
    // lookup, so no raw tool output can ever be returned as an answer.
    vi.mocked(processStreamingText).mockResolvedValue({
      fullText: "truncated",
    } as never)
    vi.mocked(streamText).mockImplementation((options) => {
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
        textStream: [],
        finishReason: Promise.reject(new Error("total timeout")),
      } as never
    })

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
      retrySleep: async () => undefined,
    })

    expect(streamText).toHaveBeenCalledTimes(4)
    expect(result).toBeNull()
  })

  test("does not fail over after an MCP tool starts", async () => {
    const { processStreamingText } = await import("@inboxos.io/ai")
    const { getAIToolset } = await import("@inboxos.io/ai/server")
    vi.mocked(processStreamingText).mockResolvedValueOnce({
      fullText: "truncated",
    } as never)
    vi.mocked(streamText).mockImplementationOnce(() => {
      const toolsetOptions = vi.mocked(getAIToolset).mock.calls[0]?.[0]
      toolsetOptions?.onMcpToolCall?.("crm_update_contact")
      return {
        textStream: [],
        finishReason: Promise.reject(new Error("total timeout")),
      } as never
    })

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({
        models: [
          { provider: "openai", model: "gpt-5.4-mini" },
          { provider: "openai", model: "gpt-5.4" },
        ],
      }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(streamText).toHaveBeenCalledTimes(1)
    expect(result?.usedFallbackText).toBe(false)
    expect(result?.fullText).toBe("")
  })

  test("does not let disabled integrations crowd out an eligible backup", async () => {
    findOpenaiCompatibleMock.mockImplementation(
      async ({ id }: { id: string }) =>
        id === "working"
          ? { id, enabled: true, autoReply: false }
          : { id, enabled: false, autoReply: false },
    )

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

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: models as AIAgentModel["models"] }),
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })

    expect(streamText).toHaveBeenCalledTimes(1)
    expect(result?.provider).toBe("openaiCompatible")
    expect(result?.modelId).toBe("working-model")
  })
})
