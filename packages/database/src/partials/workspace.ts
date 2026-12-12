import { z } from "zod"

export const SMART_RESPONSE_DELAY_OPTIONS = [
  3, 5, 10, 15, 20, 30, 45, 60, 120, 180,
] as const
export type SmartResponseDelayOption =
  (typeof SMART_RESPONSE_DELAY_OPTIONS)[number]

export const isSmartResponseDelayOption = (
  value: unknown,
): value is SmartResponseDelayOption =>
  typeof value === "number" &&
  (SMART_RESPONSE_DELAY_OPTIONS as readonly number[]).includes(value)

/**
 * Bounds of the "auto-reply to unanswered messages" lookback window, in hours
 * (CB-76). The 5-minute sweep only answers a contact message newer than this
 * window, so a workspace can never be back-filled further than a week. One
 * source for the column default, the service validation and the builder form.
 */
export const AUTO_REPLY_UNREPLIED_WINDOW_HOURS = {
  min: 1,
  max: 168,
  default: 24,
} as const

export const workspaceMemberRoles = z.enum(["owner", "agent"])
export type WorkspaceMemberRole = z.infer<typeof workspaceMemberRoles>

/**
 * Controls how often the workspace's Default Reply flow may fire for the
 * same contact/channel (ContactInbox). Windows are **rolling**, not
 * calendar-based:
 * - `allTime` — no throttling, fires on every unanswered message (today's behavior).
 * - `oncePerHour` — at most once per rolling 3600s window per ContactInbox.
 * - `oncePerDay` — at most once per rolling 86400s window per ContactInbox.
 */
export const defaultReplyFrequencies = z.enum([
  "allTime",
  "oncePerHour",
  "oncePerDay",
])
export type DefaultReplyFrequency = z.infer<typeof defaultReplyFrequencies>

export const workspaceMemberPermissionsSchema = z.object({
  superAdmin: z.boolean(),
  analytics: z.boolean(),
  flows: z.boolean(),
  contacts: z.boolean(),
  onlyAssignedContacts: z.boolean(),
  emailAndPhone: z.boolean(),
  broadcast: z.boolean(),
  ecommerce: z.boolean(),
  /**
   * Master Agent, two levels: `masterAgentUse` sees the launcher and chats
   * with the agent; `masterAgentManage` also edits its configuration. Manage
   * implies use (`normalizeMasterAgentPermissions`) and `superAdmin` implies
   * both. Defaulted so every pre-existing jsonb row parses.
   */
  masterAgentUse: z.boolean().default(false),
  masterAgentManage: z.boolean().default(false),
})
export type WorkspaceMemberPermissions = z.infer<
  typeof workspaceMemberPermissionsSchema
>
/**
 * The schema's INPUT type: the two Master Agent keys are optional here because
 * they carry a default, so a form or request built from a partial JSON payload
 * still type-checks. Stored/select values use the output type above.
 */
export type WorkspaceMemberPermissionsInput = z.input<
  typeof workspaceMemberPermissionsSchema
>

export const workspaceMemberNotificationTypesSchema = z.object({
  notifyAdmin: z.boolean(),
  newMessageToHuman: z.boolean(),
  newOrder: z.boolean(),
})
export type WorkspaceMemberNotificationTypes = z.infer<
  typeof workspaceMemberNotificationTypesSchema
>

export const workspaceMemberNotificationChannelsSchema = z.object({
  messenger: z.boolean(),
  email: z.boolean(),
  telegram: z.boolean(),
  browser: z.boolean(),
})
export type WorkspaceMemberNotificationChannels = z.infer<
  typeof workspaceMemberNotificationChannelsSchema
>
