import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findLatestIncomingForConversation: vi.fn(),
  detectConversationAndContactInbox: vi.fn(),
  findWorkspaceById: vi.fn(),
  isActiveNow: vi.fn(),
  findTriggerMessage: vi.fn(),
  getContactInputAttachments: vi.fn(),
  resolveConversationAiPause: vi.fn(),
  composePausedDraft: vi.fn(),
  buildAutomatedResponseTurnContext: vi.fn(),
}))

vi.mock("@inboxos.io/business", () => ({
  autoReplyUnrepliedService: {
    findLatestIncomingForConversation: mocks.findLatestIncomingForConversation,
  },
  getContactInputAttachments: mocks.getContactInputAttachments,
  workspaceService: {
    findById: mocks.findWorkspaceById,
    isActiveNow: mocks.isActiveNow,
  },
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  createMessageRepository: vi.fn(async () => ({
    findTriggerMessage: mocks.findTriggerMessage,
  })),
  getSafeSinceTime: () => new Date(0),
}))

vi.mock("../src/lib/db", () => ({
  detectConversationAndContactInbox: mocks.detectConversationAndContactInbox,
}))

vi.mock("../src/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

vi.mock("../src/integration/handlers/automated-response/ai-pause", () => ({
  composePausedDraft: mocks.composePausedDraft,
  resolveConversationAiPause: mocks.resolveConversationAiPause,
}))

vi.mock("../src/integration/handlers/automated-response/turn-context", () => ({
  buildAutomatedResponseTurnContext: mocks.buildAutomatedResponseTurnContext,
  isDraftableTurn: () => true,
  isSupportedDocumentMimeType: () => false,
  isSupportedImageMimeType: () => false,
}))

const { generateAiDraft } = await import(
  "../src/integration/handlers/automated-response/generate-draft"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findLatestIncomingForConversation.mockResolvedValue({
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    messageId: "msg-1",
    createdAt: new Date(),
    botEnabled: true,
    hasAnswerableContent: true,
  })
  mocks.detectConversationAndContactInbox.mockResolvedValue({
    conversation: { id: "conv-1", workspaceId: "ws-1", botEnabled: true },
    contactInbox: { id: "ci-1", inboxId: "inbox-1", createdAt: new Date() },
  })
  mocks.findWorkspaceById.mockResolvedValue({ id: "ws-1" })
  mocks.isActiveNow.mockReturnValue(true)
  mocks.findTriggerMessage.mockResolvedValue({
    id: "msg-1",
    senderType: "contact",
    text: "Hello",
  })
  mocks.getContactInputAttachments.mockReturnValue([])
  mocks.resolveConversationAiPause.mockResolvedValue({
    paused: false,
    reason: null,
  })
  mocks.composePausedDraft.mockResolvedValue({
    status: "drafted",
    draftId: "draft-1",
    superseded: 0,
  })
})

describe("generateAiDraft", () => {
  test("skips when no incoming contact message exists", async () => {
    mocks.findLatestIncomingForConversation.mockResolvedValueOnce(null)

    await generateAiDraft({ workspaceId: "ws-1", conversationId: "conv-1" })

    expect(mocks.composePausedDraft).not.toHaveBeenCalled()
  })

  test("composes a manual draft without sending to channel", async () => {
    await generateAiDraft({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      triggerMessageId: "msg-1",
    })

    expect(mocks.composePausedDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "ai_paused",
        triggerMessageId: "msg-1",
        isManualDraft: true,
        draftable: true,
      }),
    )
  })
})
