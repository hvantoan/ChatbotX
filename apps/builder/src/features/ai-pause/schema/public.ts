import {
  AI_PAUSE_MAX_MINUTES,
  aiDraftReasons,
  aiDraftSkipReasons,
  aiDraftStatuses,
  aiPauseDefaultModes,
  aiPauseModes,
  aiPauseScheduleDirections,
} from "@inboxos.io/database/partials"
import { zodBigintAsString } from "@inboxos.io/utils"
import z from "zod"

/**
 * Public (workspace-token) request/response schemas for the AI pause surface.
 * Kept in one module so the private (session) API reuses the same resource
 * schemas — the two paths must answer identically.
 */

export const AI_PAUSE_REASON_SEMANTICS =
  "Priority, highest first: `kill_switch`, `schedule`, the conversation's own state (`conversation`), the channel default, the workspace default. The kill switch and the schedule only ever pause. `resumeAt` is null when only a write lifts the pause (kill switch, an indefinite pause, a `paused` default, or a schedule with no later window in the next 14 days)."

export const aiPauseReasonSchema = z
  .enum([
    "kill_switch",
    "schedule",
    "conversation",
    "channel_default",
    "workspace_default",
  ])
  .describe(`Which source decided the answer. ${AI_PAUSE_REASON_SEMANTICS}`)

export const aiPauseSourceSchema = z.object({
  level: aiPauseReasonSchema.describe("Level that decided the answer."),
  id: z
    .string()
    .describe(
      "Id of the row that decided it: the workspace settings row (kill switch, workspace default), the working-hours id (schedule), the conversation id, or the inbox id (channel default).",
    ),
})

export const aiPauseStateSchema = z.object({
  paused: z.boolean().describe("True when the AI must not reply."),
  reason: aiPauseReasonSchema
    .nullable()
    .describe("Winning pause source, or null when the AI may reply."),
  resumeAt: z.coerce
    .date()
    .nullable()
    .describe(
      "When the pause lifts on its own; null when only a write lifts it.",
    ),
  source: aiPauseSourceSchema
    .nullable()
    .describe(
      "Row that decided the answer; null only for a conversation id that this workspace does not have.",
    ),
})

export const aiPauseConversationStateResponse = aiPauseStateSchema.extend({
  conversationId: z.string().describe("The conversation this answer is about."),
  mode: aiPauseModes
    .nullable()
    .describe(
      "The conversation's own stored state: `indefinite`, `timed`, `staff_reply`, `running_override`, or null when it has none.",
    ),
  pausedUntil: z.coerce
    .date()
    .nullable()
    .describe("Stored end of a `timed`/`staff_reply` pause."),
  pausedAt: z.coerce
    .date()
    .nullable()
    .describe("When the state was last written."),
  pausedByUserId: z
    .string()
    .nullable()
    .describe("Who wrote it; null for a system-driven pause."),
})

export const conversationAiPauseIdParam = z.object({
  conversationId: zodBigintAsString().describe(
    "Conversation id. Get it from `conversations.list`.",
  ),
})

export const listConversationAiPauseRequest = z.object({
  conversationIds: z
    .array(zodBigintAsString())
    .min(1)
    .max(100)
    .describe(
      "Conversation ids to resolve, at most 100. Ids come from `conversations.list`. The answer keeps this order.",
    ),
})

export const listConversationAiPauseResponse = z.object({
  data: z
    .array(
      aiPauseStateSchema.extend({
        conversationId: z
          .string()
          .describe("The conversation this answer is about."),
      }),
    )
    .describe("One answer per requested id, in the requested order."),
})

const setConversationAiPauseBody = z
  .object({
    conversationId: zodBigintAsString().describe(
      "Conversation id. Get it from `conversations.list`.",
    ),
    mode: z
      .enum(["indefinite", "timed"])
      .describe(
        "`indefinite` pauses until a human resumes the conversation; `timed` pauses until an instant (`durationMinutes`, `pausedUntil` or `untilEndOfDay`).",
      ),
    durationMinutes: z
      .number()
      .int()
      .positive()
      .max(AI_PAUSE_MAX_MINUTES)
      .optional()
      .describe(
        `Length of a \`timed\` pause in minutes, at most ${AI_PAUSE_MAX_MINUTES} (30 days). Alternative to \`pausedUntil\` and \`untilEndOfDay\`.`,
      ),
    pausedUntil: z.coerce
      .date()
      .optional()
      .describe(
        "Explicit end instant of a `timed` pause. Must be in the future. Alternative to `durationMinutes` and `untilEndOfDay`.",
      ),
    untilEndOfDay: z
      .boolean()
      .optional()
      .describe(
        "Pause a `timed` pause until 23:59:59 today in the workspace timezone. Alternative to `durationMinutes` and `pausedUntil`.",
      ),
  })
  .refine(
    (value) =>
      value.mode === "indefinite"
        ? !(value.durationMinutes || value.pausedUntil || value.untilEndOfDay)
        : [
            value.durationMinutes,
            value.pausedUntil,
            value.untilEndOfDay,
          ].filter(Boolean).length === 1,
    {
      message:
        "An indefinite pause takes no end; a timed pause takes exactly one of durationMinutes, pausedUntil or untilEndOfDay",
      path: ["mode"],
    },
  )

export const setConversationAiPauseRequest = setConversationAiPauseBody

export const aiPauseEffectiveSettingsSchema = z.object({
  staffReplyAutoPauseEnabled: z
    .boolean()
    .describe("Pause the AI when a staff member replies to the conversation."),
  staffReplyAutoPauseMinutes: z
    .number()
    .int()
    .describe(
      "How long a staff reply keeps the AI paused; 0 = until a human resumes.",
    ),
  workingHoursId: z
    .string()
    .nullable()
    .describe("Schedule whose open hours drive the pause; null = no schedule."),
  scheduleDirection: aiPauseScheduleDirections.describe(
    "`pause_during_hours` pauses inside the schedule's open hours, `pause_outside_hours` pauses outside them.",
  ),
  defaultMode: aiPauseDefaultModes.describe(
    "What a conversation without its own pause state does: `running` lets the AI answer, `paused` keeps it silent.",
  ),
})

export const aiPauseChannelOverridesSchema = z.object({
  staffReplyAutoPauseEnabled: z.boolean().nullable(),
  staffReplyAutoPauseMinutes: z.number().int().nullable(),
  workingHoursId: z.string().nullable(),
  scheduleDirection: aiPauseScheduleDirections.nullable(),
  defaultMode: aiPauseDefaultModes.nullable(),
})

export const aiPauseChannelSettingsResponse = z.object({
  settings: aiPauseEffectiveSettingsSchema.describe(
    "Effective values for this channel, with the workspace row's (or the defaults') filling every field the channel does not override.",
  ),
  source: z
    .enum(["inherited", "channel"])
    .describe(
      "`channel` when this inbox has a settings row of its own, `inherited` when it reads the workspace's values.",
    ),
  overrides: aiPauseChannelOverridesSchema.describe(
    "Raw channel values; null means the field inherits from the workspace.",
  ),
})

export const aiPauseInboxIdParam = z.object({
  inboxId: zodBigintAsString().describe(
    "Inbox id. Get it from `inboxes.list`.",
  ),
})

export const setAiPauseChannelSettingsRequest = z.object({
  inboxId: zodBigintAsString().describe(
    "Inbox id. Get it from `inboxes.list`.",
  ),
  staffReplyAutoPauseEnabled: z
    .boolean()
    .nullable()
    .optional()
    .describe(
      "Pause the AI when a staff member replies. Omit to keep the stored value; null clears it back to inherited.",
    ),
  staffReplyAutoPauseMinutes: z
    .number()
    .int()
    .min(0)
    .max(AI_PAUSE_MAX_MINUTES)
    .nullable()
    .optional()
    .describe(
      `How long a staff reply keeps the AI paused (0 = until a human resumes), at most ${AI_PAUSE_MAX_MINUTES}. Omit to keep the stored value; null clears it back to inherited.`,
    ),
  workingHoursId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Schedule from `workingHours.list` whose open hours drive the pause. A schedule of another workspace is not found, and an overnight shift is rejected. Omit to keep the stored value; null clears it back to inherited.",
    ),
  scheduleDirection: aiPauseScheduleDirections
    .nullable()
    .optional()
    .describe(
      "Whether open hours pause or un-pause the AI. Omit to keep the stored value; null clears it back to inherited.",
    ),
  defaultMode: aiPauseDefaultModes
    .nullable()
    .optional()
    .describe(
      "What a conversation without its own pause state does. Omit to keep the stored value; null clears it back to inherited.",
    ),
})

export const workspaceAiPauseSettingsResponse = z.object({
  settings: aiPauseEffectiveSettingsSchema.describe(
    "Effective workspace values, with the built-in defaults filling anything never configured.",
  ),
  isConfigured: z
    .boolean()
    .describe(
      "False when nobody saved workspace AI pause settings yet, so `settings` is entirely the built-in defaults.",
    ),
})

export const setWorkspaceAiPauseSettingsRequest = z.object({
  staffReplyAutoPauseEnabled: z
    .boolean()
    .describe("Pause the AI when a staff member replies to a conversation."),
  staffReplyAutoPauseMinutes: z
    .number()
    .int()
    .min(0)
    .max(AI_PAUSE_MAX_MINUTES)
    .describe(
      `How long a staff reply keeps the AI paused (0 = until a human resumes), at most ${AI_PAUSE_MAX_MINUTES}.`,
    ),
  workingHoursId: z
    .string()
    .nullable()
    .describe(
      "Schedule from `workingHours.list` whose open hours drive the pause; null = no schedule. A schedule of another workspace is not found, and an overnight shift is rejected.",
    ),
  scheduleDirection: aiPauseScheduleDirections.describe(
    "`pause_during_hours` pauses inside the schedule's open hours, `pause_outside_hours` pauses outside them.",
  ),
  defaultMode: aiPauseDefaultModes.describe(
    "What a conversation without its own pause state does: `running` lets the AI answer, `paused` keeps it silent until a human resumes.",
  ),
})

export const aiPauseKillSwitchResponse = z.object({
  enabled: z
    .boolean()
    .describe(
      "True while the AI is stopped for every conversation of the workspace.",
    ),
  enabledAt: z.coerce
    .date()
    .nullable()
    .describe("When the switch was turned on."),
  enabledByUserId: z
    .string()
    .nullable()
    .describe("Who turned it on; null for a system-driven switch."),
  reason: z.string().nullable().describe("Free-text reason shown to the team."),
})

export const enableAiPauseKillSwitchRequest = z.object({
  reason: z
    .string()
    .max(500)
    .optional()
    .describe(
      "Why the AI is being stopped; shown to the team in the inbox and the audit log.",
    ),
})

export const aiDraftSchema = z.object({
  id: z.string().describe("Draft id."),
  conversationId: z.string().describe("Conversation the draft answers."),
  triggerMessageId: z
    .string()
    .describe(
      "Customer message the draft answers. No message row is required for it.",
    ),
  content: z.string().describe("Suggested reply text."),
  status: aiDraftStatuses.describe(
    "`pending` (not resolved yet), `used` (sent as-is), `edited` (sent after a human changed it), `skipped` (never sent).",
  ),
  skipReason: aiDraftSkipReasons
    .nullable()
    .describe(
      "Why a skipped draft never went out; only set while `status` is `skipped`.",
    ),
  reason: aiDraftReasons.describe(
    "Why the AI drafted instead of replying: `ai_paused` or `bot_off`.",
  ),
  sentMessageId: z
    .string()
    .nullable()
    .describe("The message a `used`/`edited` draft became."),
  aiAgentId: z.string().nullable().describe("The AI agent that produced it."),
  createdAt: z.coerce.date().describe("When the draft was produced."),
  resolvedAt: z.coerce
    .date()
    .nullable()
    .describe("When it was used, edited or skipped; null while pending."),
})

export const listAiDraftsRequest = z.object({
  conversationId: zodBigintAsString().describe(
    "Conversation id. Get it from `conversations.list`.",
  ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum drafts to return. Defaults to 20, newest first."),
})

export const listAiDraftQueueRequest = z.object({
  status: aiDraftStatuses
    .optional()
    .describe(
      "Filter drafts by status (`pending`, `used`, `edited`, `skipped`).",
    ),
  inboxId: zodBigintAsString()
    .optional()
    .describe("Filter drafts by inbox id from `inboxes.list`."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of drafts to return (1-100)."),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Number of matching drafts to skip for pagination."),
})

export const aiDraftQueueItemSchema = z.object({
  draft: aiDraftSchema,
  conversationId: z.string(),
  contactInboxId: z.string(),
  inboxId: z.string(),
})

export const listAiDraftQueueResponse = z.object({
  data: z.array(aiDraftQueueItemSchema),
})

export const listAiDraftsResponse = z.object({
  data: z.array(aiDraftSchema).describe("Pending drafts, newest first."),
})

export const latestAiDraftResponse = z.object({
  draft: aiDraftSchema
    .nullable()
    .describe(
      "The conversation's latest pending draft, or null when it has none.",
    ),
})

export const generateAiDraftRequest = z.object({
  conversationId: zodBigintAsString().describe(
    "Conversation id. Get it from `conversations.list`.",
  ),
  triggerMessageId: zodBigintAsString()
    .optional()
    .describe(
      "Optional incoming contact message id to draft a reply for. Defaults to the latest incoming contact message in the conversation.",
    ),
})

export const generateAiDraftResponse = z.object({
  queued: z
    .boolean()
    .describe("True when a background AI draft generation job was enqueued."),
  deduplicated: z
    .boolean()
    .describe(
      "True when a recent request for the same conversation is still within cooldown.",
    ),
  cooldownSeconds: z
    .number()
    .int()
    .positive()
    .describe("Cooldown window in seconds before another request is enqueued."),
})

export const markAiDraftRequest = z
  .object({
    draftId: zodBigintAsString().describe(
      "Draft id from `aiPause.listDrafts`.",
    ),
    status: z
      .enum(["used", "edited", "skipped"])
      .describe(
        "`used` = sent unchanged, `edited` = sent after a human changed the text, `skipped` = never sent. A draft can only leave `pending` once.",
      ),
    sentMessageId: zodBigintAsString()
      .optional()
      .describe(
        "Message the draft became. Required for `used`/`edited`, forbidden for `skipped`.",
      ),
    skipReason: aiDraftSkipReasons
      .optional()
      .describe(
        "Why a `skipped` draft never went out. Required for `skipped`, forbidden otherwise.",
      ),
  })
  .refine(
    (value) =>
      value.status === "skipped"
        ? Boolean(value.skipReason) && !value.sentMessageId
        : Boolean(value.sentMessageId) && !value.skipReason,
    {
      message:
        "A used/edited draft needs sentMessageId and no skipReason; a skipped draft needs skipReason and no sentMessageId",
      path: ["status"],
    },
  )
