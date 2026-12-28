import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockEmit,
  mockEvaluateInboundMessage,
  mockFindEnabledForWorkspace,
  mockIntegrationQueueAdd,
  mockLogProviderError,
  mockResolveRoute,
  mockRunExclusive,
  mockWriteMetadata,
  mockHandoffExecute,
  mockFindActiveFlow,
  mockFindAgent,
  mockHandleExhaustedAiTurn,
  mockListOnShiftUserIds,
  mockRunAgentReply,
} = vi.hoisted(() => ({
  mockEmit: vi.fn(),
  mockEvaluateInboundMessage: vi.fn(),
  mockFindEnabledForWorkspace: vi.fn(),
  mockIntegrationQueueAdd: vi.fn(),
  mockLogProviderError: vi.fn(),
  mockResolveRoute: vi.fn(),
  mockRunExclusive: vi.fn(),
  mockWriteMetadata: vi.fn(),
  mockHandoffExecute: vi.fn(),
  mockFindActiveFlow: vi.fn(),
  mockFindAgent: vi.fn(),
  mockHandleExhaustedAiTurn: vi.fn(),
  mockListOnShiftUserIds: vi.fn(),
  mockRunAgentReply: vi.fn(),
}))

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

  aiTimeouts: { aiTotal: 30_000 },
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
  aiAgentService: { findByIdForWorkspace: mockFindAgent },
  conversationService: { claimAssignmentIfUnassigned: vi.fn() },
  decisionEvaluationService: {
    evaluateInboundMessage: mockEvaluateInboundMessage,
  },
  flowService: { findActiveById: mockFindActiveFlow },
  globalRouterService: {
    findEnabledForWorkspace: mockFindEnabledForWorkspace,
    resolveRoute: mockResolveRoute,
    writeMetadata: mockWriteMetadata,
  },
  inboxTeamService: { exists: vi.fn() },
  logProviderErrorForChannel: mockLogProviderError,
  isUserOnShift: async (props: {
    workspaceId: string
    userId: string
    at?: Date
  }) =>
    (
      await mockListOnShiftUserIds({
        workspaceId: props.workspaceId,
        userIds: [props.userId],
        at: props.at,
      })
    ).has(props.userId),
  workspaceMemberService: { findMembership: vi.fn() },
}))

vi.mock("@inboxos.io/event-bus", () => ({ emit: mockEmit }))
vi.mock("@inboxos.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook",
}))
vi.mock("@inboxos.io/redis", () => ({
  distributedLock: { runExclusive: mockRunExclusive },
  isLockAcquisitionError: () => false,
}))
vi.mock("@inboxos.io/worker-config", () => ({
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mockIntegrationQueueAdd },
}))
// The real logger is a pino instance: every level the code under test uses must
// exist, or a log call inside a try block turns into a thrown TypeError and the
// branch silently reports `retryableFailure` (which is what CB-78's first CI run
// did to the `pausedOrBotOff` case).
vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))
vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: mockHandoffExecute },
}))
vi.mock("../src/integration/handlers/automated-response/replies", () => ({
  replyByAI: vi.fn(),
}))
vi.mock(
  "../src/integration/handlers/automated-response/run-agent-reply",
  () => ({
    runAgentReply: mockRunAgentReply,
  }),
)
vi.mock(
  "../src/integration/handlers/automated-response/fallback-handoff",
  () => ({
    handleExhaustedAiTurn: mockHandleExhaustedAiTurn,
    recordAiFallbackActivity: vi.fn(),
  }),
)

const { runAgentReply } = await import(
  "../src/integration/handlers/automated-response/run-agent-reply"
)
const {
  isGlobalRouterEligibleMessage,
  runGlobalRouter,
  shouldStopAutomatedResponseAfterGlobalRouter,
  shouldRunGlobalRouterAfterAutomatedResponse,
} = await import("../src/integration/handlers/automated-response/global-router")

const routerInput = {
  contactId: "contact-1",
  contactInbox: { channel: "webchat", id: "contact-inbox-1" },
  contactInboxId: "contact-inbox-1",
  conversation: { id: "conversation-1", workspaceId: "workspace-1" },
  conversationId: "conversation-1",
  defaultReplyFrequency: "allTime",
  messageId: "message-1",
  senderType: "contact",
  text: "private inbound text",
  workspace: { timezone: "Asia/Ho_Chi_Minh" },
  workspaceId: "workspace-1",
}

describe("Global Router worker boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRunExclusive.mockImplementation(async ({ fn }) => fn())
    mockListOnShiftUserIds.mockImplementation(
      async ({ userIds }: { userIds: string[] }) => new Set(userIds),
    )
  })

  test("only accepts latest contact text containing a letter or number", () => {
    expect(
      isGlobalRouterEligibleMessage({ senderType: "contact", text: "giá?" }),
    ).toBe(true)
    expect(
      isGlobalRouterEligibleMessage({ senderType: "contact", text: "👍" }),
    ).toBe(false)
    expect(
      isGlobalRouterEligibleMessage({ senderType: "bot", text: "help" }),
    ).toBe(false)
    expect(isGlobalRouterEligibleMessage({ text: "   " })).toBe(false)
  })

  test("runs after an empty Keyword queue but not after a handled Keyword", () => {
    expect(
      shouldRunGlobalRouterAfterAutomatedResponse({
        status: "noEligibleMessage",
      }),
    ).toBe(true)
    expect(
      shouldRunGlobalRouterAfterAutomatedResponse({ status: "noMatch" }),
    ).toBe(true)
    expect(
      shouldRunGlobalRouterAfterAutomatedResponse({ status: "handled" }),
    ).toBe(false)
  })

  test("lets the legacy default path handle an unavailable destination", () => {
    expect(shouldStopAutomatedResponseAfterGlobalRouter("unavailable")).toBe(
      false,
    )
    expect(shouldStopAutomatedResponseAfterGlobalRouter("success")).toBe(true)
    expect(shouldStopAutomatedResponseAfterGlobalRouter("contention")).toBe(
      true,
    )
  })

  test("returns to legacy for an invalid router while recording redacted analytics", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      reason: "configInvalid",
      status: "invalid",
    })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("invalid")

    expect(mockLogProviderError).toHaveBeenCalledWith(
      "webchat",
      expect.objectContaining({
        contactId: "contact-1",
        workspaceId: "workspace-1",
      }),
    )
    expect(mockEmit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        metadata: expect.objectContaining({
          fallbackReason: "global_router_config_invalid",
        }),
      }),
    )
    expect(JSON.stringify(mockEmit.mock.calls)).not.toContain(
      "private inbound text",
    )
  })

  test("returns unavailable when the mandatory fallback is stale", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "flow-1", type: "flow" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "thresholdUnmet" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "unavailable",
    )

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
    // The caller will now enter the legacy default path because no router
    // destination was dispatched.
    expect(mockEmit).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        metadata: expect.objectContaining({
          fallbackReason: "global_router_fallback_failed",
        }),
      }),
    )
  })

  test("propagates retryable failures before an AI response is confirmed", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "agent-1", type: "aiAgent" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "thresholdUnmet" })
    mockFindAgent.mockResolvedValue({ id: "agent-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "retryableFailure",
    )

    expect(runAgentReply).toHaveBeenCalledWith(
      expect.objectContaining({ callerOwnsFallback: true }),
    )
  })

  test("queues the selected Flow route with a deterministic primary job id", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "fallback-flow", type: "flow" },
        routes: [
          {
            destination: { id: "primary-flow", type: "flow" },
            type: "choice",
            value: "route_to_flow",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "route_to_flow", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "primary-flow", type: "flow" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })
    mockFindActiveFlow.mockResolvedValue({ currentVersionId: "version-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "primary-flow" }),
      }),
      expect.objectContaining({
        jobId: "global-router-flow-contact-inbox-1-message-1",
      }),
    )
  })

  test("queues the mandatory fallback Flow when a choice has no route", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "fallback-flow", type: "flow" }, routes: [] },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "other", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({ destination: null })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })
    mockFindActiveFlow.mockResolvedValue({ currentVersionId: "version-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "fallback-flow" }),
      }),
      expect.objectContaining({
        jobId: "global-router-flow-contact-inbox-1-message-1-fallback",
      }),
    )
  })

  test("uses the fallback Flow when metadata persistence fails", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "fallback-flow", type: "flow" },
        routes: [
          {
            destination: { id: "primary-flow", type: "flow" },
            type: "choice",
            value: "route_to_flow",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "route_to_flow", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "primary-flow", type: "flow" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "failed" })
    mockFindActiveFlow.mockResolvedValue({ currentVersionId: "version-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "fallback-flow" }),
      }),
      expect.objectContaining({
        jobId: "global-router-flow-contact-inbox-1-message-1-fallback",
      }),
    )
  })

  test("uses the fallback Flow when the selected Flow is no longer active", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "fallback-flow", type: "flow" },
        routes: [
          {
            destination: { id: "primary-flow", type: "flow" },
            type: "choice",
            value: "route_to_flow",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "route_to_flow", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "primary-flow", type: "flow" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })
    mockFindActiveFlow
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ currentVersionId: "version-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "fallback-flow" }),
      }),
      expect.objectContaining({
        jobId: "global-router-flow-contact-inbox-1-message-1-fallback",
      }),
    )
  })

  test("returns contention without dispatching a second destination", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "fallback-flow", type: "flow" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "contention" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "contention",
    )

    expect(mockIntegrationQueueAdd).not.toHaveBeenCalled()
  })

  test("passes the source channel to human handoff analytics", async () => {
    const business = await import("@inboxos.io/business")
    vi.mocked(business.workspaceMemberService.findMembership).mockResolvedValue(
      {} as never,
    )
    mockHandoffExecute.mockResolvedValue({ status: "handedOff" })
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "user-1", type: "user" },
        routes: [
          {
            destination: { id: "user-1", type: "user" },
            type: "choice",
            value: "buy",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "buy", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "user-1", type: "user" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "terminal",
    )

    expect(mockHandoffExecute).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "webchat" }),
    )
  })
  test("routes to the fallback without a handoff when the user destination is off shift", async () => {
    const business = await import("@inboxos.io/business")
    vi.mocked(business.workspaceMemberService.findMembership).mockResolvedValue(
      {} as never,
    )
    mockListOnShiftUserIds.mockResolvedValue(new Set())
    mockFindActiveFlow.mockResolvedValue({ currentVersionId: "version-1" })
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "fallback-flow", type: "flow" },
        routes: [
          {
            destination: { id: "user-1", type: "user" },
            type: "choice",
            value: "buy",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "buy", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "user-1", type: "user" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockHandoffExecute).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).toHaveBeenCalledTimes(1)
  })

  // CB-78: an AI destination that ran out of providers and retries must never
  // throw back into BullMQ (that would replay the whole job), and the fallback
  // agent resolves the turn through the shared handoff helper.
  test("hands an exhausted fallback AI agent to CB-78 and terminates", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "agent-1", type: "aiAgent" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "thresholdUnmet" })
    mockFindAgent.mockResolvedValue({ id: "agent-1", salesProfile: null })
    mockRunAgentReply.mockResolvedValue({ result: null, outcome: "exhausted" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "terminal",
    )

    expect(mockHandleExhaustedAiTurn).toHaveBeenCalledTimes(1)
    expect(mockHandleExhaustedAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact-1",
        conversation: expect.objectContaining({ id: "conversation-1" }),
        salesProfile: null,
        triggerMessageId: "message-1",
        triggerType: "bot_response_global_router_fallback",
        workspaceId: "workspace-1",
      }),
    )
    // No "fallback destination failed" analytics: the turn was resolved.
    expect(mockEmit).not.toHaveBeenCalled()
  })

  test("keeps routing to the configured fallback when the primary AI agent exhausts", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: {
        fallback: { id: "fallback-flow", type: "flow" },
        routes: [
          {
            destination: { id: "primary-agent", type: "aiAgent" },
            type: "choice",
            value: "route_to_agent",
          },
        ],
      },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({
      answer: { choice: "route_to_agent", confidence: 1, type: "choice" },
      status: "answer",
    })
    mockResolveRoute.mockReturnValue({
      destination: { id: "primary-agent", type: "aiAgent" },
    })
    mockWriteMetadata.mockResolvedValue({ status: "skipped" })
    mockFindAgent.mockResolvedValue({ id: "primary-agent" })
    mockRunAgentReply.mockResolvedValue({ result: null, outcome: "exhausted" })
    mockFindActiveFlow.mockResolvedValue({ currentVersionId: "version-1" })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe("success")

    expect(mockHandleExhaustedAiTurn).not.toHaveBeenCalled()
    expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "fallback-flow" }),
      }),
      expect.objectContaining({
        jobId: "global-router-flow-contact-inbox-1-message-1-fallback",
      }),
    )
  })

  test("terminates without CB-78 when part of the reply already went out", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "agent-1", type: "aiAgent" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "thresholdUnmet" })
    mockFindAgent.mockResolvedValue({ id: "agent-1" })
    mockRunAgentReply.mockResolvedValue({
      result: { responded: true },
      outcome: "sideEffectStopped",
    })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "terminal",
    )

    expect(mockHandleExhaustedAiTurn).not.toHaveBeenCalled()
  })

  test("terminates without CB-78 when a human took the turn during the retries", async () => {
    mockFindEnabledForWorkspace.mockResolvedValue({
      config: { fallback: { id: "agent-1", type: "aiAgent" } },
      connection: {},
      profile: { id: "profile-1" },
      status: "usable",
    })
    mockEvaluateInboundMessage.mockResolvedValue({ status: "thresholdUnmet" })
    mockFindAgent.mockResolvedValue({ id: "agent-1" })
    mockRunAgentReply.mockResolvedValue({
      result: null,
      outcome: "pausedOrBotOff",
    })

    await expect(runGlobalRouter(routerInput as never)).resolves.toBe(
      "terminal",
    )

    expect(mockHandleExhaustedAiTurn).not.toHaveBeenCalled()
  })
})
