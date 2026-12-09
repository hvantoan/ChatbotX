import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "../../client"
import type { AiPauseMode } from "../../partials"
import { conversationModel } from "../../schema"

/**
 * The pause columns of one conversation, cheap enough to read in bulk. Carries
 * `workspaceId` so the cross-workspace resume scan can still write each settled
 * row with a workspace-scoped update.
 */
export type ConversationAiPauseState = {
  id: string
  workspaceId: string
  aiPauseMode: AiPauseMode | null
  aiPausedUntil: Date | null
  aiPausedAt: Date | null
  aiPausedByUserId: string | null
}

export type SetConversationAiPauseInput = {
  workspaceId: string
  conversationId: string
  mode: AiPauseMode
  /**
   * Instant a `timed`/`staff_reply` pause ends. Required for those two modes and
   * ignored (stored `NULL`) for `indefinite`/`running_override`.
   */
  pausedUntil?: Date | null
  /** When the state was written; defaults to now. */
  pausedAt?: Date
  /** Who wrote it; `null` for a system-driven pause. */
  pausedByUserId?: string | null
}

const pauseColumns = {
  id: conversationModel.id,
  workspaceId: conversationModel.workspaceId,
  aiPauseMode: conversationModel.aiPauseMode,
  aiPausedUntil: conversationModel.aiPausedUntil,
  aiPausedAt: conversationModel.aiPausedAt,
  aiPausedByUserId: conversationModel.aiPausedByUserId,
}

const isTimedMode = (mode: AiPauseMode): boolean =>
  mode === "timed" || mode === "staff_reply"

/** Modes an expired instant may settle; the others never end on their own. */
const settleableModes: AiPauseMode[] = ["timed", "staff_reply"]

/**
 * The AI agent's own pause state on a conversation — deliberately separate from
 * `botEnabled`/`botResumeAt`, which keep their existing meaning. Every write is
 * scoped by `workspaceId`. The one read that is not (`listDueResumes`) is the
 * cross-workspace resume scan and says so.
 */
export const conversationAiPauseRepository = {
  /**
   * Writes a pause state, stamping who and when. A timed mode without an end
   * instant is refused here rather than stored as a pause that never resumes.
   * An `indefinite`/`running_override` write clears `aiPausedUntil`, so a stale
   * instant can never outlive its mode.
   */
  async setPause(
    input: SetConversationAiPauseInput,
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState | null> {
    if (isTimedMode(input.mode) && !input.pausedUntil) {
      throw new Error(`A ${input.mode} AI pause needs a pause end instant`)
    }
    const [row] = await tx
      .update(conversationModel)
      .set({
        aiPauseMode: input.mode,
        aiPausedUntil: isTimedMode(input.mode)
          ? (input.pausedUntil ?? null)
          : null,
        aiPausedAt: input.pausedAt ?? new Date(),
        aiPausedByUserId: input.pausedByUserId ?? null,
      })
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(conversationModel.id, input.conversationId),
        ),
      )
      .returning(pauseColumns)
    return row ?? null
  },

  /**
   * Writes a staff-reply pause without shortening a stronger one already on the
   * row: an explicit indefinite pause always wins, and a later active timed
   * instant is never moved earlier. A zero-minute staff auto-pause is stored as
   * `indefinite`, which extends every finite timed state. `null` means either
   * the conversation is outside the workspace or the existing state won.
   */
  async extendStaffReplyPause(
    input: SetConversationAiPauseInput & {
      mode: "indefinite" | "staff_reply"
    },
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState | null> {
    if (input.mode === "staff_reply" && !input.pausedUntil) {
      throw new Error("A staff_reply AI pause needs a pause end instant")
    }
    const pausedUntil = input.pausedUntil ?? new Date(0)
    const canWrite =
      input.mode === "indefinite"
        ? or(
            isNull(conversationModel.aiPauseMode),
            ne(conversationModel.aiPauseMode, "indefinite"),
          )
        : or(
            isNull(conversationModel.aiPauseMode),
            and(
              ne(conversationModel.aiPauseMode, "indefinite"),
              or(
                isNull(conversationModel.aiPausedUntil),
                lte(conversationModel.aiPausedUntil, pausedUntil),
              ),
            ),
          )
    const [row] = await tx
      .update(conversationModel)
      .set({
        aiPauseMode: input.mode,
        aiPausedUntil:
          input.mode === "staff_reply" ? (input.pausedUntil ?? null) : null,
        aiPausedAt: input.pausedAt ?? new Date(),
        aiPausedByUserId: input.pausedByUserId ?? null,
      })
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(conversationModel.id, input.conversationId),
          canWrite,
        ),
      )
      .returning(pauseColumns)
    return row ?? null
  },

  /**
   * Drops the conversation's own state entirely, so the resolver falls back to
   * the channel/workspace `defaultMode`. `null` when the conversation is gone or
   * belongs to another workspace.
   */
  async clearPause(
    input: { workspaceId: string; conversationId: string },
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState | null> {
    const [row] = await tx
      .update(conversationModel)
      .set({
        aiPauseMode: null,
        aiPausedUntil: null,
        aiPausedAt: null,
        aiPausedByUserId: null,
      })
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(conversationModel.id, input.conversationId),
        ),
      )
      .returning(pauseColumns)
    return row ?? null
  },

  /**
   * The pause state of a page of conversations, in one statement. The caller
   * owns the page size: a conversation list passes the ids it already loaded.
   */
  async findManyByConversationIds(
    input: { workspaceId: string; conversationIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState[]> {
    if (input.conversationIds.length === 0) {
      return []
    }
    return await tx
      .select(pauseColumns)
      .from(conversationModel)
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          inArray(conversationModel.id, input.conversationIds),
        ),
      )
  },

  /**
   * Settles one expired pause: drops the conversation's own state so the
   * resolver falls back to its channel/workspace default. Guarded on the mode
   * and the instant, so running it twice (or after a staff message pushed the
   * instant forward) changes nothing and reports `null` — the resume job is
   * idempotent and never shortens a pause that was extended after it was read.
   * `indefinite` and `running_override` are never matched.
   */
  async settleExpiredPause(
    input: { workspaceId: string; conversationId: string; until: Date },
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState | null> {
    const [row] = await tx
      .update(conversationModel)
      .set({
        aiPauseMode: null,
        aiPausedUntil: null,
        aiPausedAt: null,
        aiPausedByUserId: null,
      })
      .where(
        and(
          eq(conversationModel.workspaceId, input.workspaceId),
          eq(conversationModel.id, input.conversationId),
          inArray(conversationModel.aiPauseMode, settleableModes),
          isNotNull(conversationModel.aiPausedUntil),
          lte(conversationModel.aiPausedUntil, input.until),
        ),
      )
      .returning(pauseColumns)
    return row ?? null
  },

  /**
   * Conversations whose timed pause has expired, oldest first, at most `limit`.
   * The resume job (CB-70) runs across all workspaces — it is the one query here
   * that is not workspace-scoped, and it only reads. It is served by the partial
   * `Conversation_aiPausedUntil_idx`.
   */
  async listDueResumes(
    input: { until: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<ConversationAiPauseState[]> {
    if (input.limit <= 0) {
      return []
    }
    return await tx
      .select(pauseColumns)
      .from(conversationModel)
      .where(
        and(
          isNotNull(conversationModel.aiPausedUntil),
          lte(conversationModel.aiPausedUntil, input.until),
        ),
      )
      .orderBy(
        sql`${conversationModel.aiPausedUntil} ASC`,
        sql`${conversationModel.id} ASC`,
      )
      .limit(input.limit)
  },
}
