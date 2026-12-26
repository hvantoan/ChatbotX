import { sql } from "drizzle-orm"
import {
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AiDraftReason,
  type AiDraftSkipReason,
  type AiDraftStatus,
  aiDraftReasons,
  aiDraftSkipReasons,
  aiDraftStatuses,
} from "../partials/ai-pause"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { aiAgentModel } from "./ai-agent"
import { conversationModel } from "./conversation"
import { workspaceModel } from "./workspace"

export const aiDraftStatus = pgEnum(
  "aiDraftStatus",
  aiDraftStatuses.options as [string, ...string[]],
)
export const aiDraftSkipReason = pgEnum(
  "aiDraftSkipReason",
  aiDraftSkipReasons.options as [string, ...string[]],
)
export const aiDraftReason = pgEnum(
  "aiDraftReason",
  aiDraftReasons.options as [string, ...string[]],
)

/**
 * A reply the AI composed while it was not allowed to answer (its own pause
 * state, or the conversation bot switch), stored for a human to use, edit or
 * dismiss instead of sending.
 *
 * One draft per customer turn. The unique key
 * `(workspaceId, conversationId, triggerMessageId)` lets a worker retry upsert
 * the same turn instead of stacking duplicates.
 *
 * Drafts are never deleted by a normal flow — phase 2 learns a staff style from
 * them. They are removed only with the conversation or the workspace purge,
 * which is why `AiDraft` is drained before `Conversation` in the workspace
 * purge.
 */
export const aiDraftModel = pgTable(
  "AIDraft",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    conversationId: bigintAsString()
      .notNull()
      .references(() => conversationModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    /**
     * The customer message this draft answers. No foreign key on purpose:
     * `Message` is a compressed TimescaleDB hypertable with no foreign keys at
     * all, so a reference to it would drag cascade DML into compressed chunks.
     */
    triggerMessageId: bigintAsString().notNull(),
    /** The suggested reply text, as generated. */
    content: text().notNull(),
    /** Where the draft is in its lifecycle; see `aiDraftStatuses`. */
    status: aiDraftStatus().$type<AiDraftStatus>().notNull().default("pending"),
    /** Why it was skipped, only while `status` is `skipped`. */
    skipReason: aiDraftSkipReason().$type<AiDraftSkipReason>(),
    /** Why a draft was produced at all instead of a sent reply. */
    reason: aiDraftReason().$type<AiDraftReason>().notNull(),
    /**
     * The message the draft became when a human sent it. No foreign key for the
     * same reason as `triggerMessageId`.
     */
    sentMessageId: bigintAsString(),
    /** The agent that produced it; `set null` so deleting the agent keeps the row. */
    aiAgentId: bigintAsString().references(() => aiAgentModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    /** When the draft was used, edited or skipped; NULL while pending. */
    resolvedAt: timestamp(timestampConfig),
  },
  (table) => [
    // One draft per turn: a retried worker upserts instead of duplicating.
    uniqueIndex("AIDraft_workspaceId_conversationId_triggerMessageId_key").on(
      table.workspaceId,
      table.conversationId,
      table.triggerMessageId,
    ),
    index("AIDraft_workspaceId_conversationId_status_idx").on(
      table.workspaceId,
      table.conversationId,
      table.status,
    ),
    index("AIDraft_workspaceId_status_createdAt_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    // Conversation delete cascades look up children by `conversationId` alone;
    // neither index above leads with it.
    index("AIDraft_conversationId_idx").on(table.conversationId),
    index("AIDraft_aiAgentId_idx")
      .on(table.aiAgentId)
      .where(sql`${table.aiAgentId} IS NOT NULL`),
  ],
)
