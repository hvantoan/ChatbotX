import {
  and,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  lt,
  sql,
} from "../../client"
import type {
  AiDraftReason,
  AiDraftSkipReason,
  AiDraftStatus,
} from "../../partials"
import { aiDraftModel } from "../../schema"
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

  /** One pending draft, for an authorization check before resolving it. */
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
}
