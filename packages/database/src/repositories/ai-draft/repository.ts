import {
  and,
  type DatabaseClient,
  db,
  eq,
  gt,
  gte,
  inArray,
  lt,
  sql,
} from "../../client"
import type {
  AiDraftReason,
  AiDraftSkipReason,
  AiDraftStatus,
} from "../../partials"
import {
  aiDraftModel,
  contactInboxModel,
  conversationModel,
} from "../../schema"
import type { AiDraftModel } from "../../types"

export type UpsertAiDraftInput = {
  workspaceId: string
  conversationId: string
  /** The customer message the draft answers (a `Message` id, no FK). */
  triggerMessageId: string
  content: string
  reason: AiDraftReason
  aiAgentId?: string | null
}

export type MarkAiDraftTerminalStatus = Exclude<AiDraftStatus, "pending">

export type MarkAiDraftStatusInput = {
  workspaceId: string
  draftId: string
  /** Optional owning-conversation guard for send-time draft attribution. */
  conversationId?: string
  status: MarkAiDraftTerminalStatus
  /** Required for `skipped`, must stay unset otherwise. */
  skipReason?: AiDraftSkipReason | null
  /** The message a `used`/`edited` draft became. */
  sentMessageId?: string | null
  /** Instant it was resolved; defaults to now. */
  resolvedAt?: Date
}

const draftScope = (input: {
  workspaceId: string
  draftId: string
  conversationId?: string
}) =>
  and(
    eq(aiDraftModel.workspaceId, input.workspaceId),
    eq(aiDraftModel.id, input.draftId),
    input.conversationId
      ? eq(aiDraftModel.conversationId, input.conversationId)
      : undefined,
  )

/**
 * Stored suggestions the AI produced while it was not allowed to reply. Every
 * query is scoped by `workspaceId`; drafts are never deleted here (only the
 * conversation/workspace purge removes them), so a status change is the only
 * way a draft leaves `pending`.
 */
export const aiDraftRepository = {
  /**
   * Create-or-update the draft of one customer turn. The unique key
   * `(workspaceId, conversationId, triggerMessageId)` turns a worker retry into
   * an update of the same row instead of a duplicate.
   *
   * A draft that already reached a terminal status (`used`/`edited`/`skipped`)
   * is left untouched: `setWhere` keeps a retry from rewriting the text a human
   * already sent or dismissed. `null` means exactly that — the caller keeps
   * whatever it had.
   */
  async upsert(
    input: UpsertAiDraftInput,
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    const { workspaceId, conversationId, triggerMessageId, ...values } = input
    const [row] = await tx
      .insert(aiDraftModel)
      .values({
        workspaceId,
        conversationId,
        triggerMessageId,
        content: values.content,
        reason: values.reason,
        aiAgentId: values.aiAgentId ?? null,
        status: "pending",
        skipReason: null,
        sentMessageId: null,
        resolvedAt: null,
      })
      .onConflictDoUpdate({
        target: [
          aiDraftModel.workspaceId,
          aiDraftModel.conversationId,
          aiDraftModel.triggerMessageId,
        ],
        set: {
          content: values.content,
          reason: values.reason,
          aiAgentId: values.aiAgentId ?? null,
        },
        setWhere: eq(aiDraftModel.status, "pending"),
      })
      .returning()
    return row ?? null
  },

  async findById(
    input: { workspaceId: string; draftId: string },
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    const [row] = await tx
      .select()
      .from(aiDraftModel)
      .where(draftScope(input))
      .limit(1)
    return row ?? null
  },

  async findPendingById(
    input: { workspaceId: string; draftId: string },
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    const [row] = await tx
      .select()
      .from(aiDraftModel)
      .where(and(draftScope(input), eq(aiDraftModel.status, "pending")))
      .limit(1)
    return row ?? null
  },

  /**
   * The draft of one customer turn, whatever its status. The worker reads this
   * before composing a new one: a turn that already has a row (pending, or
   * terminal and therefore never resurrectable) must not cost a second model
   * call when the same job is delivered twice.
   */
  async findByTriggerMessageId(
    input: {
      workspaceId: string
      conversationId: string
      triggerMessageId: string
    },
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    const [row] = await tx
      .select()
      .from(aiDraftModel)
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          eq(aiDraftModel.triggerMessageId, input.triggerMessageId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** The conversation's pending drafts, newest first. */
  async listPending(
    input: { workspaceId: string; conversationId: string; limit?: number },
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel[]> {
    const limit = input.limit ?? 20
    if (limit <= 0) {
      return []
    }
    return await tx
      .select()
      .from(aiDraftModel)
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          eq(aiDraftModel.status, "pending"),
        ),
      )
      .orderBy(
        sql`${aiDraftModel.createdAt} DESC`,
        sql`${aiDraftModel.id} DESC`,
      )
      .limit(limit)
  },

  /**
   * Moves one pending draft to a terminal status. `skipped` needs a reason and
   * `used`/`edited` take the sent message; sending the wrong one for the status
   * is a programming error, not a value to store. A draft that is already
   * terminal (or belongs to another workspace) yields `null`.
   */
  async markStatus(
    input: MarkAiDraftStatusInput,
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    if (input.status === "skipped" && !input.skipReason) {
      throw new Error("A skipped AI draft needs a skip reason")
    }
    if (input.status !== "skipped" && input.skipReason) {
      throw new Error("Only a skipped AI draft carries a skip reason")
    }
    const [row] = await tx
      .update(aiDraftModel)
      .set({
        status: input.status,
        skipReason:
          input.status === "skipped" ? (input.skipReason ?? null) : null,
        sentMessageId: input.sentMessageId ?? null,
        resolvedAt: input.resolvedAt ?? new Date(),
      })
      .where(and(draftScope(input), eq(aiDraftModel.status, "pending")))
      .returning()
    return row ?? null
  },

  /**
   * Skips every pending draft of the conversation, e.g. when a newer customer
   * message arrives or a staff member replies. Returns how many were skipped.
   */
  async markPendingSkipped(
    input: {
      workspaceId: string
      conversationId: string
      skipReason: AiDraftSkipReason
      resolvedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const rows = await tx
      .update(aiDraftModel)
      .set({
        status: "skipped",
        skipReason: input.skipReason,
        resolvedAt: input.resolvedAt ?? new Date(),
      })
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          eq(aiDraftModel.status, "pending"),
        ),
      )
      .returning({ id: aiDraftModel.id })
    return rows.length
  },

  /**
   * Skips the pending drafts of turns older than the turn named. Trigger
   * message ids are snowflakes, so this compares the customer-turn order rather
   * than the order in which concurrent generation jobs happened to finish.
   * Returns how many were skipped.
   */
  async markPendingSkippedExcept(
    input: {
      workspaceId: string
      conversationId: string
      exceptTriggerMessageId: string
      skipReason: AiDraftSkipReason
      resolvedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const rows = await tx
      .update(aiDraftModel)
      .set({
        status: "skipped",
        skipReason: input.skipReason,
        resolvedAt: input.resolvedAt ?? new Date(),
      })
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          lt(aiDraftModel.triggerMessageId, input.exceptTriggerMessageId),
          eq(aiDraftModel.status, "pending"),
        ),
      )
      .returning({ id: aiDraftModel.id })
    return rows.length
  },

  /** True when a newer customer turn already has a draft row of any status. */
  async hasNewerThan(
    input: {
      workspaceId: string
      conversationId: string
      triggerMessageId: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: aiDraftModel.id })
      .from(aiDraftModel)
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          gt(aiDraftModel.triggerMessageId, input.triggerMessageId),
        ),
      )
      .limit(1)
    return Boolean(row)
  },

  /**
   * Skips every pending draft of several conversations at once, e.g. when a
   * batch of conversations is archived. Returns how many were skipped.
   */
  async markPendingSkippedMany(
    input: {
      workspaceId: string
      conversationIds: string[]
      skipReason: AiDraftSkipReason
      resolvedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    if (input.conversationIds.length === 0) {
      return 0
    }
    const rows = await tx
      .update(aiDraftModel)
      .set({
        status: "skipped",
        skipReason: input.skipReason,
        resolvedAt: input.resolvedAt ?? new Date(),
      })
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          inArray(aiDraftModel.conversationId, input.conversationIds),
          eq(aiDraftModel.status, "pending"),
        ),
      )
      .returning({ id: aiDraftModel.id })
    return rows.length
  },

  /**
   * The conversation's latest pending draft, if any. The inbox badge only needs
   * to know whether one exists, and `id` is enough to fetch it.
   */
  async findLatestPendingId(
    input: { workspaceId: string; conversationId: string },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ id: aiDraftModel.id })
      .from(aiDraftModel)
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          eq(aiDraftModel.conversationId, input.conversationId),
          eq(aiDraftModel.status, "pending"),
        ),
      )
      .orderBy(sql`${aiDraftModel.createdAt} DESC`)
      .limit(1)
    return row?.id ?? null
  },

  /**
   * Cập nhật lại nội dung của một draft đang `pending` với optimistic concurrency
   * (`expectedUpdatedAt`) để `regenerate` không bao giờ ghi đè bản trợ lý đang sửa hoặc vừa gửi.
   */
  async replacePendingContent(
    input: {
      workspaceId: string
      draftId: string
      content: string
      aiAgentId?: string | null
      expectedUpdatedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<AiDraftModel | null> {
    const [row] = await tx
      .update(aiDraftModel)
      .set({
        content: input.content,
        updatedAt: new Date(),
        ...(input.aiAgentId === undefined
          ? {}
          : { aiAgentId: input.aiAgentId }),
      })
      .where(
        and(
          draftScope(input),
          eq(aiDraftModel.status, "pending"),
          input.expectedUpdatedAt
            ? eq(aiDraftModel.updatedAt, input.expectedUpdatedAt)
            : undefined,
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Danh sách draft toàn workspace (có thể lọc theo `status`, `inboxId`, `channelType`)
   * dùng index `AIDraft_workspaceId_status_createdAt_idx`.
   */
  async listByWorkspace(
    input: {
      workspaceId: string
      status?: AiDraftStatus
      inboxId?: string
      assignedUserId?: string
      assignedInboxTeamIds?: string[]
      restrictToAssigned?: boolean
      limit?: number
      offset?: number
    },
    tx: DatabaseClient = db,
  ): Promise<
    Array<{
      draft: AiDraftModel
      conversationId: string
      contactInboxId: string
      inboxId: string
      assignedUserId: string | null
      assignedInboxTeamId: string | null
    }>
  > {
    const limit = Math.max(1, Math.min(input.limit ?? 30, 100))
    const offset = Math.max(0, input.offset ?? 0)
    const canonicalContactInbox = tx
      .selectDistinctOn([contactInboxModel.contactId], {
        id: contactInboxModel.id,
        contactId: contactInboxModel.contactId,
        inboxId: contactInboxModel.inboxId,
      })
      .from(contactInboxModel)
      .orderBy(
        contactInboxModel.contactId,
        sql`${contactInboxModel.lastMessageAt} DESC NULLS LAST`,
        sql`${contactInboxModel.id} DESC`,
      )
      .as("canonical_ci")

    let scopeCond: ReturnType<typeof eq> | ReturnType<typeof sql> | undefined
    if (input.restrictToAssigned && input.assignedUserId) {
      scopeCond =
        input.assignedInboxTeamIds && input.assignedInboxTeamIds.length > 0
          ? sql`(${conversationModel.assignedUserId} = ${input.assignedUserId} OR ${inArray(conversationModel.assignedInboxTeamId, input.assignedInboxTeamIds)})`
          : eq(conversationModel.assignedUserId, input.assignedUserId)
    }

    const rows = await tx
      .select({
        draft: aiDraftModel,
        conversationId: conversationModel.id,
        contactInboxId: canonicalContactInbox.id,
        inboxId: canonicalContactInbox.inboxId,
        assignedUserId: conversationModel.assignedUserId,
        assignedInboxTeamId: conversationModel.assignedInboxTeamId,
      })
      .from(aiDraftModel)
      .innerJoin(
        conversationModel,
        and(
          eq(conversationModel.id, aiDraftModel.conversationId),
          eq(conversationModel.workspaceId, input.workspaceId),
        ),
      )
      .innerJoin(
        canonicalContactInbox,
        eq(canonicalContactInbox.contactId, conversationModel.contactId),
      )
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          input.status ? eq(aiDraftModel.status, input.status) : undefined,
          input.inboxId
            ? eq(canonicalContactInbox.inboxId, input.inboxId)
            : undefined,
          scopeCond,
        ),
      )
      .orderBy(
        sql`${aiDraftModel.createdAt} DESC`,
        sql`${aiDraftModel.id} DESC`,
      )
      .limit(limit)
      .offset(offset)
    return rows
  },

  /** Thống kê số lượng draft theo trạng thái cho workspace hoặc một `inboxId` trong khoảng ngày. */
  async getApprovalStatsByInbox(
    input: {
      workspaceId: string
      inboxId?: string | null
      since: Date
    },
    tx: DatabaseClient = db,
  ): Promise<{
    pending: number
    used: number
    edited: number
    skipped: number
  }> {
    const canonicalContactInbox = tx
      .selectDistinctOn([contactInboxModel.contactId], {
        contactId: contactInboxModel.contactId,
        inboxId: contactInboxModel.inboxId,
      })
      .from(contactInboxModel)
      .orderBy(
        contactInboxModel.contactId,
        sql`${contactInboxModel.lastMessageAt} DESC NULLS LAST`,
        sql`${contactInboxModel.id} DESC`,
      )
      .as("canonical_ci")

    const rows = await tx
      .select({
        status: aiDraftModel.status,
        count: sql<number>`count(*)::int`,
      })
      .from(aiDraftModel)
      .innerJoin(
        conversationModel,
        and(
          eq(conversationModel.id, aiDraftModel.conversationId),
          eq(conversationModel.workspaceId, input.workspaceId),
        ),
      )
      .innerJoin(
        canonicalContactInbox,
        eq(canonicalContactInbox.contactId, conversationModel.contactId),
      )
      .where(
        and(
          eq(aiDraftModel.workspaceId, input.workspaceId),
          gte(aiDraftModel.createdAt, input.since),
          input.inboxId
            ? eq(canonicalContactInbox.inboxId, input.inboxId)
            : undefined,
        ),
      )
      .groupBy(aiDraftModel.status)

    const counts = { pending: 0, used: 0, edited: 0, skipped: 0 }
    for (const row of rows) {
      counts[row.status] = Number(row.count)
    }
    return counts
  },
}
