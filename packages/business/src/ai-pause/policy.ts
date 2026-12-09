import {
  AI_PAUSE_DEFAULTS,
  AI_PAUSE_MAX_MINUTES,
  type AiPauseDefaultMode,
  type AiPauseScheduleDirection,
} from "@inboxos.io/database/partials"
import type { AiPauseScheduleDecision } from "./schedule"
import type {
  AiPauseChannelOverrides,
  AiPauseConversationState,
  AiPauseEffectiveSettings,
  AiPauseState,
} from "./types"

/**
 * The conversation's own contribution to the decision.
 *
 * `null` = it has no active state, so the channel/workspace default decides.
 * `override` = a human resumed the agent: it wins over both defaults but never
 * over the kill switch or the schedule (see `resolveAiPause`).
 */
export type AiPauseConversationDecision =
  | { kind: "pausing"; resumeAt: Date | null }
  | { kind: "override" }
  | null

const MS_PER_MINUTE = 60_000

/**
 * What the conversation row says at `at`. A `timed`/`staff_reply` pause whose
 * instant has passed (or that was written without one) is no state at all — the
 * read never needs a write to un-pause. `indefinite` pauses with no end, and
 * `running_override` is the explicit "let it run" signal.
 */
export function resolveConversationPause(
  state: Pick<AiPauseConversationState, "mode" | "pausedUntil">,
  at: Date,
): AiPauseConversationDecision {
  const { mode, pausedUntil } = state
  if (!mode) {
    return null
  }
  if (mode === "running_override") {
    return { kind: "override" }
  }
  if (mode === "indefinite") {
    return { kind: "pausing", resumeAt: null }
  }
  if (!(pausedUntil && pausedUntil.getTime() > at.getTime())) {
    return null
  }
  return { kind: "pausing", resumeAt: pausedUntil }
}

/**
 * The instant a staff reply keeps the AI paused until: `minutes` after `from`,
 * clamped to {@link AI_PAUSE_MAX_MINUTES}.
 *
 * `null` when `minutes` is not positive — a `0`-minute auto-pause means "until a
 * human resumes it", which the caller stores as `indefinite` (the repository
 * refuses a `timed`/`staff_reply` row without an instant, on purpose).
 */
export function computeStaffReplyPauseUntil(input: {
  from: Date
  minutes: number
}): Date | null {
  const { from, minutes } = input
  if (!(Number.isFinite(minutes) && minutes > 0)) {
    return null
  }
  const clamped = Math.min(Math.floor(minutes), AI_PAUSE_MAX_MINUTES)
  return new Date(from.getTime() + clamped * MS_PER_MINUTE)
}

/** The instant a `timed` pause of `durationMinutes` starting at `from` ends. */
export function resolvePauseUntil(input: {
  from: Date
  durationMinutes: number
}): Date {
  const clamped = Math.min(
    Math.max(Math.floor(input.durationMinutes), 1),
    AI_PAUSE_MAX_MINUTES,
  )
  return new Date(input.from.getTime() + clamped * MS_PER_MINUTE)
}

/** Which level's row the effective value came from. */
export function resolveEffectiveSettings(input: {
  workspace: AiPauseSettingsValues | null
  channel: AiPauseSettingsValues | null
}): {
  settings: AiPauseEffectiveSettings
  channelOverrides: AiPauseChannelOverrides
} {
  const { workspace, channel } = input
  const workspaceValue = {
    staffReplyAutoPauseEnabled:
      workspace?.staffReplyAutoPauseEnabled ??
      AI_PAUSE_DEFAULTS.staffReplyAutoPauseEnabled,
    staffReplyAutoPauseMinutes:
      workspace?.staffReplyAutoPauseMinutes ??
      AI_PAUSE_DEFAULTS.staffReplyAutoPauseMinutes,
    workingHoursId: workspace?.workingHoursId ?? null,
    scheduleDirection:
      workspace?.scheduleDirection ?? AI_PAUSE_DEFAULTS.scheduleDirection,
    defaultMode: workspace?.defaultMode ?? AI_PAUSE_DEFAULTS.defaultMode,
  }
  return {
    settings: {
      staffReplyAutoPauseEnabled:
        channel?.staffReplyAutoPauseEnabled ??
        workspaceValue.staffReplyAutoPauseEnabled,
      staffReplyAutoPauseMinutes:
        channel?.staffReplyAutoPauseMinutes ??
        workspaceValue.staffReplyAutoPauseMinutes,
      workingHoursId: channel?.workingHoursId ?? workspaceValue.workingHoursId,
      scheduleDirection:
        channel?.scheduleDirection ?? workspaceValue.scheduleDirection,
      defaultMode: channel?.defaultMode ?? workspaceValue.defaultMode,
    },
    channelOverrides: {
      staffReplyAutoPauseEnabled: channel?.staffReplyAutoPauseEnabled ?? null,
      staffReplyAutoPauseMinutes: channel?.staffReplyAutoPauseMinutes ?? null,
      workingHoursId: channel?.workingHoursId ?? null,
      scheduleDirection: channel?.scheduleDirection ?? null,
      defaultMode: channel?.defaultMode ?? null,
    },
  }
}

/** The nullable setting columns of one `AIPauseSettings` row. */
export type AiPauseSettingsValues = {
  staffReplyAutoPauseEnabled: boolean | null
  staffReplyAutoPauseMinutes: number | null
  workingHoursId: string | null
  scheduleDirection: AiPauseScheduleDirection | null
  defaultMode: AiPauseDefaultMode | null
}

export type AiPauseDecisionInput = {
  conversationId: string
  /** The workspace settings row id, used as the source of a workspace-level answer. */
  workspaceSettingsId: string
  /** `null` when the conversation's inbox has no settings row of its own. */
  channelDefaultMode: AiPauseDefaultMode | null
  channelId: string | null
  workspaceDefaultMode: AiPauseDefaultMode
  killSwitchEnabled: boolean
  /** `null` = no schedule configured/usable, so it is not a pause source. */
  schedule: (AiPauseScheduleDecision & { workingHoursId: string }) | null
  conversation: AiPauseConversationDecision
}

/**
 * The single answer to "may the AI reply right now, and why not?".
 *
 * Priority, highest first: kill switch, schedule, the conversation's own state,
 * the channel default, the workspace default. The kill switch and the schedule
 * only ever pause, never force the AI to run; a `running_override` conversation
 * beats both defaults but loses to them (R2). `paused` defaults pause with no
 * end (`resumeAt: null`) because only a human write lifts them.
 */
export function resolveAiPause(input: AiPauseDecisionInput): AiPauseState {
  const {
    conversationId,
    workspaceSettingsId,
    channelDefaultMode,
    channelId,
    workspaceDefaultMode,
    killSwitchEnabled,
    schedule,
    conversation,
  } = input

  if (killSwitchEnabled) {
    return {
      paused: true,
      reason: "kill_switch",
      resumeAt: null,
      source: { level: "kill_switch", id: workspaceSettingsId },
    }
  }

  if (schedule?.pausing) {
    return {
      paused: true,
      reason: "schedule",
      resumeAt: schedule.resumeAt,
      source: { level: "schedule", id: schedule.workingHoursId },
    }
  }

  if (conversation?.kind === "pausing") {
    return {
      paused: true,
      reason: "conversation",
      resumeAt: conversation.resumeAt,
      source: { level: "conversation", id: conversationId },
    }
  }

  if (conversation?.kind === "override") {
    return {
      paused: false,
      reason: null,
      resumeAt: null,
      source: { level: "conversation", id: conversationId },
    }
  }

  // The channel's effective default is the workspace value when it overrides
  // nothing, but the level is still the workspace's when there is no channel
  // row at all — that is what tells an admin which switch to change.
  const channelWins = channelDefaultMode !== null
  const defaultSource = channelWins
    ? {
        level: "channel_default" as const,
        id: channelId ?? workspaceSettingsId,
      }
    : { level: "workspace_default" as const, id: workspaceSettingsId }
  const defaultMode = channelWins ? channelDefaultMode : workspaceDefaultMode

  if (defaultMode === "paused") {
    return {
      paused: true,
      reason: defaultSource.level,
      resumeAt: null,
      source: defaultSource,
    }
  }

  return {
    paused: false,
    reason: null,
    resumeAt: null,
    source: defaultSource,
  }
}

/** The write a staff reply implies, given the effective auto-pause settings. */
export function resolveStaffReplyPause(input: {
  enabled: boolean
  minutes: number
  from: Date
}): {
  mode: "indefinite" | "staff_reply"
  pausedUntil: Date | null
} | null {
  if (!input.enabled) {
    return null
  }
  const pausedUntil = computeStaffReplyPauseUntil(input)
  return pausedUntil
    ? { mode: "staff_reply", pausedUntil }
    : { mode: "indefinite", pausedUntil: null }
}
