import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

type DraftRow = {
  id: string
  triggerMessageId: string
  content: string
  reason: string
  status: "pending" | "used" | "edited" | "skipped"
  skipReason?: string
}

const mocks = vi.hoisted(() => ({
  detectConversationAndContactInbox: vi.fn(),
  findActiveFlow: vi.fn(),
  tryAcquire: vi.fn(),
  release: vi.fn(),
  integrationQueueAdd: vi.fn(async () => undefined),
  emit: vi.fn(async () => undefined),
  findTriggerMessage: vi.fn(),
  findAIContextMessages: vi.fn(async () => []),
  findAIContextState: vi.fn(async () => null),
  processAutomatedResponse: vi.fn(),
  findDefaultAgent: vi.fn(),
  resolveModels: vi.fn(),
  resolveAiPause: vi.fn(),
  getOrInitContext: vi.fn(async () => null),
  appendHistory: vi.fn(),
  generateAIReplyText: vi.fn(),
  replyByAI: vi.fn(),
  runGlobalRouter: vi.fn(async () => "absent"),
  replyWithMatchingProducts: vi.fn(async () => false),
  recordStaffReply: vi.fn(async () => undefined),
  findByTrigger: vi.fn(),
  recordLatestDraft: vi.fn(),
  listPending: vi.fn(),
  markDraft: vi.fn(),
  isBotMessageQuotaReached: vi.fn(async () => false),
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
  drafts: new Map<string, DraftRow>(),
  nextDraftId: 1,
}))

const draftKey = (triggerMessageId: string) => triggerMessageId

vi.mock("@inboxos.io/ai", () => ({
  AI_MESSAGE_HISTORY_LOOKBACK_MS: 60_000,
  MAX_CONVERSATION_HISTORY: 50,
  systemFunctionNames: {
    imageReader: "imageReader",
    documentReader: "documentReader",
  },
}))

vi.mock("@inboxos.io/ai/server", () => ({
  aiContextService: {
    appendHistory: mocks.appendHistory,
    getOrInitContext: mocks.getOrInitContext,
    mapContextToModelMessages: (history: unknown) => history ?? [],
    mapDbMessagesToContext: (messages: unknown) => messages ?? [],
  },
}))

vi.mock("@inboxos.io/automated-response", () => ({
  automatedResponseService: { process: mocks.processAutomatedResponse },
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
  aiAgentService: { findDefault: mocks.findDefaultAgent },
  aiDefaultsService: { resolveModels: mocks.resolveModels },
  aiPauseService: {
    recordStaffReply: mocks.recordStaffReply,
    resolve: mocks.resolveAiPause,
  },
  aiDraftService: {
    findByTrigger: mocks.findByTrigger,
    listPending: mocks.listPending,
    mark: mocks.markDraft,
    recordLatest: mocks.recordLatestDraft,
  },
  getContactInputAttachments: () => [],
  workspaceService: {
    findById: vi.fn(async () => ({
      id: "workspace-1",
      defaultReply: "flow-default",
      defaultReplyFrequency: "allTime",
      timezone: "Asia/Ho_Chi_Minh",
    })),
    isActiveNow: () => true,
  },
  flowService: { findBy: mocks.findActiveFlow },
  defaultReplyThrottleService: {
    tryAcquire: mocks.tryAcquire,
    release: mocks.release,
  },
}))

vi.mock("@inboxos.io/database/errors", () => ({
  isMessageStorageError: () => false,
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  createMessageRepository: async () => ({
    findTriggerMessage: mocks.findTriggerMessage,
    findAIContextMessages: mocks.findAIContextMessages,
  }),
  findConversationAIContextState: mocks.findAIContextState,
  getSafeSinceTime: (value: Date | null) => value,
}))

vi.mock("@inboxos.io/event-bus", () => ({ emit: mocks.emit }))

vi.mock("@inboxos.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook",
}))

vi.mock("@inboxos.io/sdk", () => ({
  DOCX_MIME_TYPES: [],
  IMAGE_MIME_TYPES: [],
  PDF_MIME_TYPES: [],
}))

vi.mock("@inboxos.io/worker-config", () => ({
  IntegrationJobAction: { sendFlow: "sendFlow" },
  integrationQueue: { add: mocks.integrationQueueAdd },
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  sendTypingToChannel: vi.fn(async () => undefined),
}))

vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: mocks.detectConversationAndContactInbox,
}))

vi.mock("../src/lib/is-bot-message-quota-reached", () => ({
  isBotMessageQuotaReached: mocks.isBotMessageQuotaReached,
}))

vi.mock("../src/lib/logger", () => ({ logger: mocks.logger }))

vi.mock(
  "../src/integration/handlers/automated-response/default-reply",
  async (importOriginal) => {
    // The real default-reply module is what proves a Flow job still fires while
    // the AI is paused, so only its collaborators are mocked above.
    return await importOriginal<
      typeof import("../src/integration/handlers/automated-response/default-reply")
    >()
  },
)

vi.mock("../src/integration/handlers/automated-response/global-router", () => ({
  runGlobalRouter: mocks.runGlobalRouter,
  shouldRunGlobalRouterAfterAutomatedResponse: (status: { status: string }) =>
    status.status !== "handled",
  shouldStopAutomatedResponseAfterGlobalRouter: (status: string) =>
    status === "success" || status === "terminal" || status === "contention",
}))

vi.mock(
  "../src/integration/handlers/automated-response/product-search",
  () => ({ replyWithMatchingProducts: mocks.replyWithMatchingProducts }),
)

vi.mock("../src/integration/handlers/automated-response/replies", () => ({
  generateAIReplyText: mocks.generateAIReplyText,
  replyByAI: mocks.replyByAI,
}))

const { processAutomatedResponse } = await import(
  "../src/integration/handlers/automated-response/index"
)

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const triggerMessage = {
  id: "message-3",
  senderType: "contact",
  text: "Tôi muốn đặt lịch",
  createdAt: new Date("2026-12-09T03:00:00.000Z"),
  attachments: [],
}

const conversation = {
  id: "conversation-1",
  workspaceId: "workspace-1",
  contactId: "contact-1",
  botEnabled: true,
  additionalAttributes: null,
}

const contactInbox = {
  id: "contact-inbox-1",
  inboxId: "inbox-1",
  contactId: "contact-1",
  channel: "webchat",
  lastMessageAt: new Date("2026-12-09T03:00:00.000Z"),
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
}

const pendingDrafts = () =>
  [...mocks.drafts.values()].filter((draft) => draft.status === "pending")

const runJob = () =>
  processAutomatedResponse({
    conversationId: conversation.id,
    contactInboxId: contactInbox.id,
    messageId: triggerMessage.id,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.drafts.clear()
  mocks.nextDraftId = 1

  mocks.detectConversationAndContactInbox.mockResolvedValue({
    conversation: { ...conversation },
    contactInbox: { ...contactInbox },
  })
  mocks.findTriggerMessage.mockResolvedValue({ ...triggerMessage })
  mocks.processAutomatedResponse.mockResolvedValue({ status: "noMatch" })
  // `vi.clearAllMocks()` clears calls, not a `mockResolvedValue` override set by
  // an earlier test, so every default a test can change is restored here.
  mocks.isBotMessageQuotaReached.mockResolvedValue(false)
  mocks.getOrInitContext.mockResolvedValue(null)
  mocks.replyWithMatchingProducts.mockResolvedValue(false)
  mocks.findDefaultAgent.mockResolvedValue({
    id: "agent-1",
    models: [],
    prompt: "You are a helpful assistant.",
    maxOutputTokens: 400,
    temperature: 0.4,
  })
  mocks.resolveModels.mockResolvedValue([
    { provider: "openai", model: "gpt-test" },
  ])
  mocks.resolveAiPause.mockResolvedValue({
    paused: false,
    reason: null,
    resumeAt: null,
    source: null,
  })
  mocks.generateAIReplyText.mockResolvedValue({
    text: "Sure — which time works for you?",
    provider: "openai",
    modelId: "gpt-test",
  })
  // CB-77 turn contract: `outcome` decides whether a caller may go on to a
  // fallback, so the default is a completed reply rather than a bare result.
  mocks.replyByAI.mockResolvedValue({
    result: {
      responded: true,
      provider: "openai",
      modelId: "gpt-test",
      usedFallbackText: false,
      toolStats: {},
    },
    outcome: "responded",
  })
  mocks.findActiveFlow.mockResolvedValue({
    id: "flow-default",
    active: true,
    currentVersionId: "version-1",
  })
  mocks.tryAcquire.mockResolvedValue({
    result: "acquired",
    claimId: "claim-1",
    remainingSeconds: 60,
  })

  // Faithful draft store: one row per trigger turn, keyed like the real unique
  // index, and a terminal row is never rewritten or resurrected.
  mocks.findByTrigger.mockImplementation(
    async (input: { triggerMessageId: string }) =>
      mocks.drafts.get(draftKey(input.triggerMessageId)) ?? null,
  )
  mocks.recordLatestDraft.mockImplementation(
    (input: {
      triggerMessageId: string
      content: string
      reason: string
    }): Promise<
      | { status: "recorded"; draft: DraftRow; superseded: number }
      | { status: "already_exists" }
      | { status: "superseded" }
    > => {
      const key = draftKey(input.triggerMessageId)
      if (mocks.drafts.has(key)) {
        return { status: "already_exists" }
      }
      if (
        [...mocks.drafts.values()].some(
          (draft) => draft.triggerMessageId > input.triggerMessageId,
        )
      ) {
        return { status: "superseded" }
      }
      let superseded = 0
      for (const [draftKeyValue, draft] of mocks.drafts) {
        if (
          draft.status !== "pending" ||
          draft.triggerMessageId >= input.triggerMessageId
        ) {
          continue
        }
        mocks.drafts.set(draftKeyValue, {
          ...draft,
          status: "skipped",
          skipReason: "new_customer_message",
        })
        superseded += 1
      }
      const row: DraftRow = {
        id: `draft-${mocks.nextDraftId++}`,
        triggerMessageId: input.triggerMessageId,
        content: input.content,
        reason: input.reason,
        status: "pending",
      }
      mocks.drafts.set(key, row)
      return { status: "recorded", draft: row, superseded }
    },
  )
})

// ---------------------------------------------------------------------------
// AC-01 — both AI call sites are gated
// ---------------------------------------------------------------------------

describe("AC-01: a paused conversation calls no model at either AI call site", () => {
  test("the legacy default-agent path stores one draft and sends nothing", async () => {
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: new Date("2026-12-09T04:00:00.000Z"),
      source: { level: "conversation", id: conversation.id },
    })

    await runJob()

    expect(mocks.replyByAI).not.toHaveBeenCalled()
    expect(mocks.generateAIReplyText).toHaveBeenCalledTimes(1)
    expect(mocks.recordLatestDraft).toHaveBeenCalledTimes(1)
    expect(mocks.recordLatestDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "ai_paused",
        triggerMessageId: triggerMessage.id,
        aiAgentId: "agent-1",
      }),
    )
    expect(pendingDrafts()).toHaveLength(1)
    expect(pendingDrafts()[0]?.reason).toBe("ai_paused")
  })

  test("passes the rolling conversation summary to the generate-only prompt", async () => {
    mocks.getOrInitContext.mockResolvedValue({
      markerMessageId: null,
      history: [{ role: "user", content: "Earlier turn" }],
      summary: "The customer is choosing an appointment time.",
    })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.generateAIReplyText).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: "The customer is choosing an appointment time.",
      }),
    )
  })

  test("the Global Router path is never reached while paused", async () => {
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "channel_default",
      resumeAt: null,
      source: { level: "channel_default", id: "inbox-1" },
    })

    await runJob()

    expect(mocks.runGlobalRouter).not.toHaveBeenCalled()
    expect(mocks.replyByAI).not.toHaveBeenCalled()
    expect(pendingDrafts()).toHaveLength(1)
  })

  test("the router path still runs when the conversation is not paused", async () => {
    await runJob()

    expect(mocks.runGlobalRouter).toHaveBeenCalledTimes(1)
    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// AC-02 — bot_off, kill switch, quota, no agent
// ---------------------------------------------------------------------------

describe("AC-02: the switched-off bot drafts without running the automation chain", () => {
  test("botEnabled=false stops keywords/flows/AI and stores one bot_off draft", async () => {
    mocks.detectConversationAndContactInbox.mockResolvedValue({
      conversation: { ...conversation, botEnabled: false },
      contactInbox: { ...contactInbox },
    })

    await runJob()

    expect(mocks.processAutomatedResponse).not.toHaveBeenCalled()
    expect(mocks.replyByAI).not.toHaveBeenCalled()
    expect(mocks.runGlobalRouter).not.toHaveBeenCalled()
    expect(mocks.generateAIReplyText).toHaveBeenCalledTimes(1)
    expect(pendingDrafts()).toHaveLength(1)
    expect(pendingDrafts()[0]?.reason).toBe("bot_off")
  })

  test("a switched-off bot with the kill switch on composes nothing", async () => {
    mocks.detectConversationAndContactInbox.mockResolvedValue({
      conversation: { ...conversation, botEnabled: false },
      contactInbox: { ...contactInbox },
    })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "kill_switch",
      resumeAt: null,
      source: { level: "kill_switch", id: "settings-1" },
    })

    await runJob()

    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })

  test.each([
    ["kill switch", "kill_switch"],
    ["workspace default", "workspace_default"],
  ])("paused by the %s composes no draft", async (_label, reason) => {
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason,
      resumeAt: null,
      source: null,
    })

    await runJob()

    if (reason === "kill_switch") {
      expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
      expect(mocks.drafts.size).toBe(0)
      return
    }
    // A non-kill-switch pause is exactly the case that produces a suggestion.
    expect(pendingDrafts()).toHaveLength(1)
  })

  test("an exhausted bot-message quota composes no draft", async () => {
    mocks.isBotMessageQuotaReached.mockResolvedValue(true)
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })

  test("a workspace with no default AI agent composes no draft", async () => {
    mocks.findDefaultAgent.mockResolvedValue(null)
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// AC-03 / AC-04 — idempotency and coalescing
// ---------------------------------------------------------------------------

describe("AC-03: the same job delivered twice answers one turn once", () => {
  test("one draft row and one model call", async () => {
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()
    await runJob()

    expect(mocks.drafts.size).toBe(1)
    expect(pendingDrafts()).toHaveLength(1)
    expect(mocks.generateAIReplyText).toHaveBeenCalledTimes(1)
    expect(mocks.recordLatestDraft).toHaveBeenCalledTimes(1)
  })
})

describe("AC-04: only the latest customer turn keeps a pending draft", () => {
  test("an older pending draft is skipped with new_customer_message", async () => {
    mocks.drafts.set("message-2", {
      id: "draft-old",
      triggerMessageId: "message-2",
      content: "older suggestion",
      reason: "ai_paused",
      status: "pending",
    })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.recordLatestDraft).toHaveBeenCalledWith(
      expect.objectContaining({ triggerMessageId: triggerMessage.id }),
    )
    expect(pendingDrafts()).toHaveLength(1)
    expect(pendingDrafts()[0]?.triggerMessageId).toBe(triggerMessage.id)
    expect(mocks.drafts.get("message-2")).toEqual(
      expect.objectContaining({
        status: "skipped",
        skipReason: "new_customer_message",
      }),
    )
    expect(mocks.generateAIReplyText).toHaveBeenCalledTimes(1)
  })

  test("a pending newer turn is never skipped when the older generation finishes later", async () => {
    mocks.drafts.set("message-4", {
      id: "draft-newer",
      triggerMessageId: "message-4",
      content: "newer suggestion",
      reason: "ai_paused",
      status: "pending",
    })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.drafts.get("message-4")).toEqual(
      expect.objectContaining({ status: "pending" }),
    )
    expect(mocks.drafts.has(triggerMessage.id)).toBe(false)
  })

  test("a terminal draft of the same turn is never regenerated", async () => {
    mocks.drafts.set(triggerMessage.id, {
      id: "draft-terminal",
      triggerMessageId: triggerMessage.id,
      content: "already dismissed",
      reason: "ai_paused",
      status: "skipped",
      skipReason: "dismissed",
    })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.get(triggerMessage.id)?.skipReason).toBe("dismissed")
  })
})

// ---------------------------------------------------------------------------
// AC-07 — the non-AI chain is untouched by a pause
// ---------------------------------------------------------------------------

describe("AC-07: a pause does not stop the non-AI chain", () => {
  test("a keyword reply that handled the turn still runs, with no draft and no model call", async () => {
    mocks.processAutomatedResponse.mockResolvedValue({ status: "handled" })
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.processAutomatedResponse).toHaveBeenCalledTimes(1)
    expect(mocks.replyByAI).not.toHaveBeenCalled()
    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })

  test("the default reply flow is still enqueued while the AI is paused", async () => {
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.integrationQueueAdd).toHaveBeenCalledWith(
      "sendFlow",
      expect.objectContaining({
        data: expect.objectContaining({ flowId: "flow-default" }),
      }),
    )
    // The Flow is the only outbound job: no AI message was emitted.
    expect(mocks.replyByAI).not.toHaveBeenCalled()
    expect(pendingDrafts()).toHaveLength(1)
  })

  test("a product reply wins before the gate, so a handled turn drafts nothing", async () => {
    mocks.replyWithMatchingProducts.mockResolvedValue(true)
    mocks.resolveAiPause.mockResolvedValue({
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
    })

    await runJob()

    expect(mocks.replyWithMatchingProducts).toHaveBeenCalledTimes(1)
    expect(mocks.generateAIReplyText).not.toHaveBeenCalled()
    expect(mocks.drafts.size).toBe(0)
  })
})
