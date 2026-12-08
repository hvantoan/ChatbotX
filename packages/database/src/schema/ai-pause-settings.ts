import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AiPauseDefaultMode,
  type AiPauseScheduleDirection,
  aiPauseDefaultModes,
  aiPauseScheduleDirections,
} from "../partials/ai-pause"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { inboxModel } from "./inbox"
import { workingHoursModel } from "./working-hours"
import { workspaceModel } from "./workspace"

export const aiPauseScheduleDirection = pgEnum(
  "aiPauseScheduleDirection",
  aiPauseScheduleDirections.options as [string, ...string[]],
)
export const aiPauseDefaultMode = pgEnum(
  "aiPauseDefaultMode",
  aiPauseDefaultModes.options as [string, ...string[]],
)

/**
 * AI pause settings, one row per workspace (`inboxId IS NULL`) and at most one
 * row per channel (`inboxId` set) — the channel row inherits from the workspace
 * row. Deliberately shaped like `AIHandoverSettings`: per-channel overrides live
 * in one table so a new channel needs no migration.
 *
 * Inheritance: every setting column is NULLABLE. On a channel row a `NULL`
 * column means "use the workspace value"; on the workspace row it means "use
 * `AI_PAUSE_DEFAULTS` in `partials/ai-pause.ts`". The resolver (CB-69) is the
 * only reader of that precedence, so the table itself stores exactly what an
 * admin set and nothing more.
 *
 * The workspace-level defaults the resolver needs when there is no row at all
 * are code constants (see `AI_PAUSE_DEFAULTS`), not drizzle `.default()`s: a
 * drizzle default is not a database default and would be invisible when no row
 * exists. Every insert therefore writes the columns it owns explicitly.
 */
export const aiPauseSettingsModel = pgTable(
  "AIPauseSettings",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    /**
     * The channel this row overrides, or `NULL` for the workspace row. One row
     * per channel, enforced by the partial unique index below.
     */
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    /** Pause the AI for a while whenever a staff member replies. */
    staffReplyAutoPauseEnabled: boolean(),
    /** How long a staff reply keeps the pause; `0` means "until a human resumes". */
    staffReplyAutoPauseMinutes: integer(),
    /**
     * Schedule whose open hours drive the pause. `ON DELETE SET NULL` so
     * deleting the schedule falls back to "no schedule" instead of blocking.
     */
    workingHoursId: bigintAsString().references(() => workingHoursModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    /** Whether the schedule pauses inside or outside its open hours. */
    scheduleDirection:
      aiPauseScheduleDirection().$type<AiPauseScheduleDirection>(),
    /** What a conversation without its own active pause state does. */
    defaultMode: aiPauseDefaultMode().$type<AiPauseDefaultMode>(),
    // Kill switch: workspace row only. Channel rows keep the column defaults
    // and the resolver reads it from the workspace row.
    /** Stops the AI for every conversation of the workspace, overrides everything. */
    killSwitchEnabled: boolean().notNull().default(false),
    killSwitchEnabledAt: timestamp(timestampConfig),
    /** Who flipped the switch; `set null` so deleting the user keeps the row. */
    killSwitchEnabledByUserId: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    /** Free text shown to the team, e.g. why the switch is on. */
    killSwitchReason: text(),
  },
  (table) => [
    // One workspace row, and one row per channel.
    uniqueIndex("AIPauseSettings_workspaceId_key")
      .on(table.workspaceId)
      .where(sql`${table.inboxId} IS NULL`),
    uniqueIndex("AIPauseSettings_workspaceId_inboxId_key")
      .on(table.workspaceId, table.inboxId)
      .where(sql`${table.inboxId} IS NOT NULL`),
    // Explicit: the partial uniques above do not cover every row of a
    // workspace-scaled delete or the purge's `WHERE workspaceId = ...` batch.
    index("AIPauseSettings_workspaceId_idx").on(table.workspaceId),
    index("AIPauseSettings_inboxId_idx")
      .on(table.inboxId)
      .where(sql`${table.inboxId} IS NOT NULL`),
    index("AIPauseSettings_workingHoursId_idx")
      .on(table.workingHoursId)
      .where(sql`${table.workingHoursId} IS NOT NULL`),
    index("AIPauseSettings_killSwitchEnabledByUserId_idx")
      .on(table.killSwitchEnabledByUserId)
      .where(sql`${table.killSwitchEnabledByUserId} IS NOT NULL`),
  ],
)
