import type {
  AiPauseDefaultMode,
  AiPauseScheduleDirection,
} from "@inboxos.io/database/partials"

/**
 * The five `AIPauseSettings` columns an admin edits, as one form value. A
 * channel row stores `null` for any field it inherits; the workspace row's
 * `null` only appears before anyone saved, where the built-in defaults apply.
 */
export type AiPauseSettingsFormValues = {
  staffReplyAutoPauseEnabled: boolean
  staffReplyAutoPauseMinutes: number
  workingHoursId: string | null
  scheduleDirection: AiPauseScheduleDirection
  defaultMode: AiPauseDefaultMode
}

/**
 * Every editable field, in the order the screens render them. Kept as one list
 * so a channel's per-field reset and the workspace save cannot drift apart.
 */
export const AI_PAUSE_SETTING_FIELDS = [
  "staffReplyAutoPauseEnabled",
  "staffReplyAutoPauseMinutes",
  "workingHoursId",
  "scheduleDirection",
  "defaultMode",
] as const satisfies readonly (keyof AiPauseSettingsFormValues)[]

export type AiPauseSettingField = (typeof AI_PAUSE_SETTING_FIELDS)[number]

/** A channel's raw values; `null` is "this field inherits the workspace". */
export type AiPauseChannelOverrides = {
  [Field in AiPauseSettingField]: AiPauseSettingsFormValues[Field] | null
}

/**
 * The partial write a channel save sends: only the fields an admin changed,
 * and `null` for every field they reset back to inherited. An omitted field
 * keeps its stored value, so a save never disturbs an untouched override.
 */
export type AiPauseChannelSettingsPayload = Partial<{
  [Field in AiPauseSettingField]: AiPauseSettingsFormValues[Field] | null
}>

export const aiPauseSettingsFormValues = (
  settings: AiPauseSettingsFormValues,
): AiPauseSettingsFormValues => ({
  staffReplyAutoPauseEnabled: settings.staffReplyAutoPauseEnabled,
  staffReplyAutoPauseMinutes: settings.staffReplyAutoPauseMinutes,
  workingHoursId: settings.workingHoursId,
  scheduleDirection: settings.scheduleDirection,
  defaultMode: settings.defaultMode,
})

export const isFieldOverridden = (
  overrides: AiPauseChannelOverrides,
  field: AiPauseSettingField,
): boolean => overrides[field] !== null

export const countOverrides = (overrides: AiPauseChannelOverrides): number =>
  AI_PAUSE_SETTING_FIELDS.filter((field) => isFieldOverridden(overrides, field))
    .length

/**
 * The saved schedule id when the workspace no longer has that schedule: the
 * row was deleted, or the id belongs to another workspace. Returned so the
 * screen can warn instead of rendering an empty picker (`undefined` schedule
 * list = still loading, which is never "stale").
 */
export function findStaleScheduleId(input: {
  workingHoursId: string | null | undefined
  scheduleIds: readonly string[] | undefined
}): string | null {
  const { workingHoursId, scheduleIds } = input
  if (!(workingHoursId && scheduleIds)) {
    return null
  }
  return scheduleIds.includes(workingHoursId) ? null : workingHoursId
}

/**
 * Writes only fields the admin changed in this form session. The effective
 * server values can move underneath the form when workspace defaults are saved
 * on the same screen, so they are not a safe baseline for inferring edits. A
 * field marked for resetting is written as `null` even when its value did not
 * move, which is exactly what makes "reset to inherit" work.
 */
export function buildChannelSettingsPayload(input: {
  values: AiPauseSettingsFormValues
  editedFields: readonly AiPauseSettingField[]
  resetting: readonly AiPauseSettingField[]
}): AiPauseChannelSettingsPayload {
  const { values, editedFields, resetting } = input
  const payload: AiPauseChannelSettingsPayload = {}

  if (resetting.includes("staffReplyAutoPauseEnabled")) {
    payload.staffReplyAutoPauseEnabled = null
  } else if (editedFields.includes("staffReplyAutoPauseEnabled")) {
    payload.staffReplyAutoPauseEnabled = values.staffReplyAutoPauseEnabled
  }

  if (resetting.includes("staffReplyAutoPauseMinutes")) {
    payload.staffReplyAutoPauseMinutes = null
  } else if (editedFields.includes("staffReplyAutoPauseMinutes")) {
    payload.staffReplyAutoPauseMinutes = values.staffReplyAutoPauseMinutes
  }

  if (resetting.includes("workingHoursId")) {
    payload.workingHoursId = null
  } else if (editedFields.includes("workingHoursId")) {
    payload.workingHoursId = values.workingHoursId
  }

  if (resetting.includes("scheduleDirection")) {
    payload.scheduleDirection = null
  } else if (editedFields.includes("scheduleDirection")) {
    payload.scheduleDirection = values.scheduleDirection
  }

  if (resetting.includes("defaultMode")) {
    payload.defaultMode = null
  } else if (editedFields.includes("defaultMode")) {
    payload.defaultMode = values.defaultMode
  }

  return payload
}

export const hasPayload = (payload: AiPauseChannelSettingsPayload): boolean =>
  Object.keys(payload).length > 0
