import { index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import type { MasterAgentTurnTrace } from "../partials/master-agent"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { masterAgentMessageModel } from "./master-agent-message"
import { workspaceModel } from "./workspace"

/**
 * The trace of exactly one assistant turn: what the model was asked, which
 * tools it called with which arguments, what came back (or failed), the model
 * and prompt version that ran it, token usage, cost, duration and errors. The
 * product decision of 2026-11-27 requires every turn — failed ones included —
 * to keep a complete, replayable history so the harness can be analysed; the
 * assertion lifecycle itself stays in `MasterAgentPendingAction`.
 *
 * `trace` is written only by `masterAgentService.completeTurn`, which scrubs
 * credentials and caps sizes first: no token, `Authorization` header or API
 * key ever reaches this column, and a row never exceeds the row budget. The
 * one-row-per-turn relation is enforced by the unique `messageId` index, which
 * is also the leading index its foreign key needs (invariant 24).
 */
export const masterAgentTurnTraceModel = pgTable(
  "MasterAgentTurnTrace",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    sessionId: text().notNull(),
    /** The assistant turn this trace belongs to; one trace per turn. */
    messageId: bigintAsString()
      .notNull()
      .references(() => masterAgentMessageModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    trace: jsonb().$type<MasterAgentTurnTrace>().notNull(),
  },
  (table) => [
    // Draining the workspace deletes traces by workspaceId; this is the
    // leading index that path needs.
    index("MasterAgentTurnTrace_workspaceId_idx").on(table.workspaceId),
    index("MasterAgentTurnTrace_workspaceId_sessionId_idx").on(
      table.workspaceId,
      table.sessionId,
    ),
    // One trace per turn, and the index the messageId foreign key needs.
    uniqueIndex("MasterAgentTurnTrace_messageId_key").on(table.messageId),
  ],
)
