import { z } from "zod"

/**
 * Why a conversation's AI agent is paused. Stored on `Conversation.aiPauseMode`;
 * `NULL` means the conversation has no active state of its own and the resolver
 * (CB-69) falls back to its channel/workspace `defaultMode`.
 *
 * - `indefinite`: paused until a human resumes it; `aiPausedUntil` is NULL.
 * - `timed`: paused until `aiPausedUntil`.
 * - `staff_reply`: paused until `aiPausedUntil`, and every new staff message
 *   pushes that instant forward by the configured duration.
 * - `running_override`: a human explicitly resumed the agent, which wins over a
 *   `staff_reply` pause for the rest of the conversation.
 */
export const aiPauseModes = z.enum([
  "indefinite",
  "timed",
  "staff_reply",
  "running_override",
])
export type AiPauseMode = z.infer<typeof aiPauseModes>

/**
 * How a working-hours schedule applies to the pause setting: the agent is
 * paused inside the schedule's open hours, or outside them.
 */
export const aiPauseScheduleDirections = z.enum([
  "pause_during_hours",
  "pause_outside_hours",
])
export type AiPauseScheduleDirection = z.infer<typeof aiPauseScheduleDirections>

/**
 * What a conversation without its own active pause state does: `running` lets
 * the AI answer, `paused` keeps it silent until someone resumes it.
 */
export const aiPauseDefaultModes = z.enum(["running", "paused"])
export type AiPauseDefaultMode = z.infer<typeof aiPauseDefaultModes>

/**
 * Lifecycle of a suggested draft. Drafts are never deleted by a normal flow
 * (phase 2 learns a staff style from them); they only go away with the
 * workspace or conversation purge.
 *
 * - `pending`: waiting for a human to use, edit or dismiss it.
 * - `used`: sent as-is; `sentMessageId` points at the message.
 * - `edited`: sent after a human changed the text; `sentMessageId` is set.
 * - `skipped`: never sent; `skipReason` says what superseded it.
 */
export const aiDraftStatuses = z.enum(["pending", "used", "edited", "skipped"])
export type AiDraftStatus = z.infer<typeof aiDraftStatuses>

/** What superseded a draft that will never be sent. */
export const aiDraftSkipReasons = z.enum([
  /** A human wrote their own reply to the same turn. */
  "staff_replied",
  /** A newer customer message produced a newer draft. */
  "new_customer_message",
  /** A human dismissed the suggestion. */
  "dismissed",
  /** The conversation was closed/archived. */
  "conversation_closed",
  /** The AI was resumed, so drafts are no longer produced. */
  "ai_resumed",
])
export type AiDraftSkipReason = z.infer<typeof aiDraftSkipReasons>

/**
 * Why the AI produced a draft instead of replying: its own pause state
 * (`ai_paused`) or the pre-existing conversation bot switch (`bot_off`).
 */
export const aiDraftReasons = z.enum(["ai_paused", "bot_off"])
export type AiDraftReason = z.infer<typeof aiDraftReasons>

/**
 * Workspace-level defaults, used by the resolver when no `AIPauseSettings` row
 * exists (a workspace that never opened the settings) or when a channel row
 * leaves a column `NULL` (inherit).
 *
 * These are code constants on purpose. A drizzle `.default()` is not a database
 * default (`drizzle-database` skill), so a value the resolver relies on must
 * live where it can be read without a row — here — and every insert still
 * writes the columns explicitly.
 */
export const AI_PAUSE_DEFAULTS = {
  /** Pause the AI for a while whenever a staff member replies. */
  staffReplyAutoPauseEnabled: true,
  /** How long a staff reply keeps the AI paused. */
  staffReplyAutoPauseMinutes: 30,
  /** A configured schedule pauses inside open hours unless set otherwise. */
  scheduleDirection: "pause_during_hours",
  /** A conversation nobody paused keeps the AI answering. */
  defaultMode: "running",
} as const satisfies {
  staffReplyAutoPauseEnabled: boolean
  staffReplyAutoPauseMinutes: number
  scheduleDirection: AiPauseScheduleDirection
  defaultMode: AiPauseDefaultMode
}

/** Upper bound of `staffReplyAutoPauseMinutes` (30 days); 0 disables the wait. */
export const AI_PAUSE_MAX_MINUTES = 43_200
