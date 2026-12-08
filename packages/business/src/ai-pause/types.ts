import type {
  AiPauseDefaultMode,
  AiPauseMode,
  AiPauseScheduleDirection,
} from "@inboxos.io/database/partials"

/**
 * Which of the five sources decided the answer, in priority order:
 * kill switch > schedule > conversation state > channel default > workspace
 * default. `null` (only on {@link AiPauseState.reason}) means the AI is allowed
 * to run.
 */
export type AiPauseReason =
  | "kill_switch"
  | "schedule"
  | "conversation"
  | "channel_default"
  | "workspace_default"

/**
 * The row that decided the answer: the workspace settings row for the kill
 * switch and the workspace default, the schedule id for a schedule pause, the
 * conversation id for its own state, and the inbox id for a channel default.
 */
export type AiPauseSource = {
  level: AiPauseReason
  id: string
}

/**
 * "Is the AI allowed to reply to this conversation right now, and why not?".
 * The one shape every caller (worker inbox path, builder inbox list, CLI/MCP)
 * consumes.
 */
export type AiPauseState = {
  /** `true` = the AI must not reply. */
  paused: boolean
  /** The winning pause source, or `null` when the AI may reply. */
  reason: AiPauseReason | null
  /**
   * When the pause lifts on its own, or `null` when it needs a write
   * (`kill_switch`, an `indefinite` pause, a `paused` default, or a schedule
   * with no later open/closed window).
   */
  resumeAt: Date | null
  /**
   * The row that decided the answer. `null` only for an id that is not a
   * conversation of the workspace (`resolveMany` with a stale id).
   */
  source: AiPauseSource | null
}

/** The settings values a channel row may override and the defaults fill in. */
export type AiPauseEffectiveSettings = {
  staffReplyAutoPauseEnabled: boolean
  staffReplyAutoPauseMinutes: number
  workingHoursId: string | null
  scheduleDirection: AiPauseScheduleDirection
  defaultMode: AiPauseDefaultMode
}

/** Whether a channel's effective settings come from its own row or the workspace. */
export type AiPauseSettingsSource = "channel" | "inherited"

/**
 * A channel's effective settings plus the raw overrides. A `null` override
 * means "inherit this field from the workspace" — sending the same value back
 * through `setChannelSettings` clears it.
 */
export type AiPauseChannelSettings = {
  settings: AiPauseEffectiveSettings
  source: AiPauseSettingsSource
  overrides: AiPauseChannelOverrides
}

export type AiPauseChannelOverrides = {
  staffReplyAutoPauseEnabled: boolean | null
  staffReplyAutoPauseMinutes: number | null
  workingHoursId: string | null
  scheduleDirection: AiPauseScheduleDirection | null
  defaultMode: AiPauseDefaultMode | null
}

/** The workspace kill switch as stored, with the workspaces' no-row default. */
export type AiPauseKillSwitch = {
  enabled: boolean
  enabledAt: Date | null
  enabledByUserId: string | null
  reason: string | null
}

/** The conversation's own pause columns, straight from the row. */
export type AiPauseConversationState = {
  mode: AiPauseMode | null
  pausedUntil: Date | null
  pausedAt: Date | null
  pausedByUserId: string | null
}

/** A resolved conversation answer plus the raw state the UI renders. */
export type AiPauseConversationResolution = AiPauseState &
  AiPauseConversationState & { conversationId: string }
