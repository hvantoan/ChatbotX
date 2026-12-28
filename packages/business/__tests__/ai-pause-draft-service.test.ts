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
  transaction: vi.fn(),
  txExecute: vi.fn(),
  findByTriggerMessageId: vi.fn(),
  hasNewerThan: vi.fn(),
  markPendingSkippedExcept: vi.fn(),
  upsert: vi.fn(),
  setNumberIfNotExists: vi.fn(),
  aiAgentQueueAdd: vi.fn(),
}))

vi.mock("@inboxos.io/redis", () => ({
  distributedStore: {
    setNumberIfNotExists: mocks.setNumberIfNotExists,
  },
}))
vi.mock("@inboxos.io/worker-config", () => ({
  AI_STYLE_LEARN_PRIORITY: 7,
  AIJobAction: {
    aiStyleLearnDraft: "aiStyleLearnDraft",
    generateAiDraft: "generateAiDraft",
  },
  aiAgentQueue: { add: mocks.aiAgentQueueAdd },
}))

vi.mock("@inboxos.io/database/client", () => ({
  db: { transaction: mocks.transaction },
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  }),
}))
vi.mock("@inboxos.io/database/repositories", () => ({
  aiDraftRepository: {
    listPending: mocks.listPending,
    findPendingById: mocks.findPendingById,
    markStatus: mocks.markStatus,
    findByTriggerMessageId: mocks.findByTriggerMessageId,
    hasNewerThan: mocks.hasNewerThan,
    markPendingSkippedExcept: mocks.markPendingSkippedExcept,
    upsert: mocks.upsert,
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
  mocks.transaction.mockImplementation(
    async (fn: (tx: { execute: typeof mocks.txExecute }) => unknown) =>
      await fn({ execute: mocks.txExecute }),
  )
  mocks.txExecute.mockResolvedValue({ rows: [] })
  mocks.findByTriggerMessageId.mockResolvedValue(null)
  mocks.hasNewerThan.mockResolvedValue(false)
  mocks.markPendingSkippedExcept.mockResolvedValue(0)
  mocks.upsert.mockResolvedValue(draftRow())
  mocks.aiAgentQueueAdd.mockResolvedValue(undefined)
  mocks.setNumberIfNotExists.mockResolvedValue(true)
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

describe("recordLatest", () => {
  const input = {
    workspaceId: WORKSPACE_ID,
    conversationId: CONVERSATION_ID,
    triggerMessageId: "2000",
    content: "Newer suggestion",
    reason: "ai_paused" as const,
  }

  test("skips only older pending turns and stores the new draft in one locked transaction", async () => {
    mocks.markPendingSkippedExcept.mockResolvedValue(1)

    const result = await aiDraftService.recordLatest(input)

    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.txExecute).toHaveBeenCalledTimes(1)
    expect(mocks.markPendingSkippedExcept).toHaveBeenCalledWith(
      expect.objectContaining({
        exceptTriggerMessageId: "2000",
        skipReason: "new_customer_message",
      }),
      expect.objectContaining({ execute: mocks.txExecute }),
    )
    expect(mocks.upsert).toHaveBeenCalledWith(
      input,
      expect.objectContaining({ execute: mocks.txExecute }),
    )
    expect(result).toEqual({
      status: "recorded",
      draft: draftRow(),
      superseded: 1,
    })
  })

  test("a newer draft row wins even when the older generation finishes later", async () => {
    mocks.hasNewerThan.mockResolvedValue(true)

    await expect(aiDraftService.recordLatest(input)).resolves.toEqual({
      status: "superseded",
    })

    expect(mocks.markPendingSkippedExcept).not.toHaveBeenCalled()
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("an existing row of the same turn is not rewritten", async () => {
    mocks.findByTriggerMessageId.mockResolvedValue(draftRow())

    await expect(aiDraftService.recordLatest(input)).resolves.toEqual({
      status: "already_exists",
    })

    expect(mocks.hasNewerThan).not.toHaveBeenCalled()
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})

describe("aiDraftService.requestDraftGeneration", () => {
  beforeEach(() => {
    mocks.findConversationsByIds.mockResolvedValue([
      { id: CONVERSATION_ID, workspaceId: WORKSPACE_ID },
    ])
    mocks.setNumberIfNotExists.mockResolvedValue(true)
    mocks.aiAgentQueueAdd.mockResolvedValue(undefined)
  })

  test("enqueues generateAiDraft with a colon-free jobId when cooldown is acquired", async () => {
    const result = await aiDraftService.requestDraftGeneration({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      triggerMessageId: "msg-99",
    })

    expect(result).toEqual({
      queued: true,
      deduplicated: false,
      cooldownSeconds: 15,
    })
    expect(mocks.aiAgentQueueAdd).toHaveBeenCalledWith(
      "generateAiDraft",
      {
        type: "generateAiDraft",
        data: {
          workspaceId: WORKSPACE_ID,
          conversationId: CONVERSATION_ID,
          triggerMessageId: "msg-99",
        },
      },
      expect.objectContaining({
        jobId: expect.not.stringContaining(":"),
      }),
    )
  })

  test("deduplicates repeated clicks while cooldown is active", async () => {
    mocks.setNumberIfNotExists.mockResolvedValueOnce(false)

    const result = await aiDraftService.requestDraftGeneration({
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
    })

    expect(result).toEqual({
      queued: false,
      deduplicated: true,
      cooldownSeconds: 15,
    })
    expect(mocks.aiAgentQueueAdd).not.toHaveBeenCalled()
  })
})
