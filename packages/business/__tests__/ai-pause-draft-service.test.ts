import type { AiDraftModel } from "@inboxos.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const CONVERSATION_NOT_FOUND = /Conversation not found/
const DRAFT_NOT_FOUND = /AI draft not found/
const SKIP_NEEDS_REASON = /needs the reason/
const USED_NEEDS_MESSAGE = /needs the message it became/
const SKIPPED_NEVER_SENT = /never sent/

const mocks = vi.hoisted(() => ({
  listPending: vi.fn(),
  findPendingById: vi.fn(),
  markStatus: vi.fn(),
  findConversationsByIds: vi.fn(),
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  aiDraftRepository: {
    listPending: mocks.listPending,
    findPendingById: mocks.findPendingById,
    markStatus: mocks.markStatus,
  },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findManyByIds: mocks.findConversationsByIds },
}))

const { aiDraftService } = await import("../src/ai-pause/draft")

const WORKSPACE_ID = "ws-1"
const CONVERSATION_ID = "conv-1"
const NOW = new Date("2026-10-05T09:00:00Z")

const draftRow = (overrides: Partial<AiDraftModel> = {}): AiDraftModel => ({
  id: "draft-1",
  createdAt: NOW,
  updatedAt: NOW,
  workspaceId: WORKSPACE_ID,
  conversationId: CONVERSATION_ID,
  triggerMessageId: "msg-1",
  content: "Suggested reply",
  status: "pending",
  skipReason: null,
  reason: "ai_paused",
  sentMessageId: null,
  aiAgentId: null,
  resolvedAt: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findConversationsByIds.mockResolvedValue([{ id: CONVERSATION_ID }])
})

describe("listPending", () => {
  test("reads the workspace's pending drafts of one conversation", async () => {
    mocks.listPending.mockResolvedValue([draftRow()])

    const drafts = await aiDraftService.listPending({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
    })

    expect(mocks.listPending).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      limit: 20,
    })
    expect(drafts).toHaveLength(1)
  })

  test("a conversation of another workspace is not found", async () => {
    mocks.findConversationsByIds.mockResolvedValue([])

    await expect(
      aiDraftService.listPending({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-foreign",
      }),
    ).rejects.toThrowError(CONVERSATION_NOT_FOUND)
    expect(mocks.listPending).not.toHaveBeenCalled()
  })

  test("the latest pending draft is the first of a one-row page", async () => {
    mocks.listPending.mockResolvedValue([draftRow({ id: "draft-9" })])

    const latest = await aiDraftService.findLatestPending({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
    })

    expect(latest?.id).toBe("draft-9")
    expect(mocks.listPending).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1 }),
    )
  })

  test("no pending draft reads as null", async () => {
    mocks.listPending.mockResolvedValue([])

    expect(
      await aiDraftService.findLatestPending({
        workspaceId: WORKSPACE_ID,
        conversationId: CONVERSATION_ID,
      }),
    ).toBeNull()
  })
})

describe("mark — status transitions", () => {
  test("pending -> used needs the message it became", async () => {
    mocks.markStatus.mockResolvedValue(
      draftRow({ status: "used", sentMessageId: "msg-2", resolvedAt: NOW }),
    )

    const row = await aiDraftService.mark({
      workspaceId: WORKSPACE_ID,
      draftId: "draft-1",
      status: "used",
      sentMessageId: "msg-2",
      resolvedAt: NOW,
    })

    expect(mocks.markStatus).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      draftId: "draft-1",
      status: "used",
      skipReason: null,
      sentMessageId: "msg-2",
      resolvedAt: NOW,
    })
    expect(row.status).toBe("used")
  })

  test("pending -> edited also records the sent message", async () => {
    mocks.markStatus.mockResolvedValue(
      draftRow({ status: "edited", sentMessageId: "msg-3", resolvedAt: NOW }),
    )

    await aiDraftService.mark({
      workspaceId: WORKSPACE_ID,
      draftId: "draft-1",
      status: "edited",
      sentMessageId: "msg-3",
    })

    expect(mocks.markStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: "edited", sentMessageId: "msg-3" }),
    )
  })

  test("pending -> skipped needs a reason and carries no sent message", async () => {
    mocks.markStatus.mockResolvedValue(
      draftRow({ status: "skipped", skipReason: "dismissed", resolvedAt: NOW }),
    )

    await aiDraftService.mark({
      workspaceId: WORKSPACE_ID,
      draftId: "draft-1",
      status: "skipped",
      skipReason: "dismissed",
    })

    expect(mocks.markStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "skipped",
        skipReason: "dismissed",
        sentMessageId: null,
      }),
    )
  })

  test("skipping without a reason is refused before any write", async () => {
    await expect(
      aiDraftService.mark({
        workspaceId: WORKSPACE_ID,
        draftId: "draft-1",
        status: "skipped",
      }),
    ).rejects.toThrowError(SKIP_NEEDS_REASON)
    expect(mocks.markStatus).not.toHaveBeenCalled()
  })

  test("using a draft without a sent message is refused before any write", async () => {
    await expect(
      aiDraftService.mark({
        workspaceId: WORKSPACE_ID,
        draftId: "draft-1",
        status: "used",
      }),
    ).rejects.toThrowError(USED_NEEDS_MESSAGE)
    expect(mocks.markStatus).not.toHaveBeenCalled()
  })

  test("a skipped draft cannot carry a sent message", async () => {
    await expect(
      aiDraftService.mark({
        workspaceId: WORKSPACE_ID,
        draftId: "draft-1",
        status: "skipped",
        skipReason: "dismissed",
        sentMessageId: "msg-2",
      }),
    ).rejects.toThrowError(SKIPPED_NEVER_SENT)
    expect(mocks.markStatus).not.toHaveBeenCalled()
  })

  test("a terminal draft is never resurrected: the repository's null is a 404", async () => {
    mocks.markStatus.mockResolvedValue(null)

    await expect(
      aiDraftService.mark({
        workspaceId: WORKSPACE_ID,
        draftId: "draft-already-used",
        status: "skipped",
        skipReason: "dismissed",
      }),
    ).rejects.toThrowError(DRAFT_NOT_FOUND)
  })

  test("an assigned-only member can resolve their own conversation's draft", async () => {
    mocks.findPendingById.mockResolvedValue(draftRow())
    mocks.findConversationsByIds.mockResolvedValue([
      {
        id: CONVERSATION_ID,
        assignedUserId: "user-me",
        assignedInboxTeamId: null,
      },
    ])
    mocks.markStatus.mockResolvedValue(
      draftRow({ status: "used", sentMessageId: "msg-2" }),
    )

    await aiDraftService.mark({
      workspaceId: WORKSPACE_ID,
      draftId: "draft-1",
      status: "used",
      sentMessageId: "msg-2",
      accessScope: { chatScope: "assigned", teamIds: [], userId: "user-me" },
    })

    expect(mocks.markStatus).toHaveBeenCalledTimes(1)
  })

  test("an assigned-only member cannot read or resolve another member's draft", async () => {
    mocks.findPendingById.mockResolvedValue(draftRow())
    mocks.findConversationsByIds.mockResolvedValue([
      {
        id: CONVERSATION_ID,
        assignedUserId: "user-other",
        assignedInboxTeamId: null,
      },
    ])

    await expect(
      aiDraftService.mark({
        workspaceId: WORKSPACE_ID,
        draftId: "draft-1",
        status: "used",
        sentMessageId: "msg-2",
        accessScope: { chatScope: "assigned", teamIds: [], userId: "user-me" },
      }),
    ).rejects.toThrowError(DRAFT_NOT_FOUND)
    expect(mocks.markStatus).not.toHaveBeenCalled()
  })

  test("a draft of another workspace is the same 404, never a permission error", async () => {
    mocks.markStatus.mockResolvedValue(null)

    await expect(
      aiDraftService.mark({
        workspaceId: "ws-other",
        draftId: "draft-1",
        status: "used",
        sentMessageId: "msg-2",
      }),
    ).rejects.toThrowError(DRAFT_NOT_FOUND)
    expect(mocks.markStatus).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-other" }),
    )
  })
})
