"use client"

import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { ComboboxField } from "@inboxos.io/ui/components/form/combobox-field"
import { InputNumberField } from "@inboxos.io/ui/components/form/input-number-field"
import { RadioGroupField } from "@inboxos.io/ui/components/form/radio-group-field"
import type { SelectOption } from "@inboxos.io/ui/components/form/select-field"
import { SwitchField } from "@inboxos.io/ui/components/form/switch-field"
import { useTranslations } from "next-intl"
import { type ReactNode, useMemo } from "react"
import type { AiPauseSettingField } from "../lib/settings"

type AiPauseSettingsFieldsProps = {
  /** `workingHours.list` options for the schedule picker. */
  scheduleOptions: SelectOption[]
  disabled?: boolean
  /** Fields that are queued for a reset: they cannot be edited until saved. */
  disabledFields?: readonly AiPauseSettingField[]
  /**
   * Rendered above the schedule picker: the stale-schedule warning needs to sit
   * where the admin sees the broken value, not at the top of the card.
   */
  scheduleWarning?: ReactNode
  /**
   * Rendered under one field. The workspace screen needs nothing here; the
   * channel screen uses it for the inherited/overridden badge and the reset
   * action, which is per field.
   */
  renderFieldFooter?: (field: AiPauseSettingField) => ReactNode
}

/**
 * The five AI pause fields, shared by the workspace and the channel screen so
 * the two can never drift in label, bound or option order. It reads and writes
 * react-hook-form only; each screen owns its own save.
 */
export function AiPauseSettingsFields({
  scheduleOptions,
  disabled = false,
  disabledFields,
  scheduleWarning,
  renderFieldFooter,
}: AiPauseSettingsFieldsProps) {
  const t = useTranslations("aiPause.settings")
  const isDisabled = (field: AiPauseSettingField) =>
    disabled || (disabledFields?.includes(field) ?? false)

  const directionOptions = useMemo(
    () => [
      {
        value: "pause_during_hours",
        label: t("workspace.direction.pauseDuringHours"),
        description: t("workspace.direction.pauseDuringHoursDescription"),
      },
      {
        value: "pause_outside_hours",
        label: t("workspace.direction.pauseOutsideHours"),
        description: t("workspace.direction.pauseOutsideHoursDescription"),
      },
    ],
    [t],
  )

  const defaultModeOptions = useMemo(
    () => [
      {
        value: "running",
        label: t("workspace.defaultMode.running"),
        description: t("workspace.defaultMode.runningDescription"),
      },
      {
        value: "paused",
        label: t("workspace.defaultMode.paused"),
        description: t("workspace.defaultMode.pausedDescription"),
      },
    ],
    [t],
  )

  return (
    <>
      <SwitchField
        description={t("workspace.staffReplyEnabled.description")}
        disabled={isDisabled("staffReplyAutoPauseEnabled")}
        label={t("workspace.staffReplyEnabled.label")}
        name="staffReplyAutoPauseEnabled"
      />
      {renderFieldFooter?.("staffReplyAutoPauseEnabled")}

      <InputNumberField
        description={t("workspace.staffReplyMinutes.description")}
        disabled={isDisabled("staffReplyAutoPauseMinutes")}
        label={t("workspace.staffReplyMinutes.label")}
        max={AI_PAUSE_MAX_MINUTES}
        min={0}
        name="staffReplyAutoPauseMinutes"
      />
      {renderFieldFooter?.("staffReplyAutoPauseMinutes")}

      {scheduleWarning}
      <ComboboxField
        allowClear
        clearLabel={t("workspace.schedule.clearLabel")}
        description={t("workspace.schedule.description")}
        disabled={isDisabled("workingHoursId")}
        emptyText={t("workspace.schedule.emptyText")}
        emptyValue={null}
        label={t("workspace.schedule.label")}
        name="workingHoursId"
        options={scheduleOptions}
        placeholder={t("workspace.schedule.placeholder")}
        searchPlaceholder={t("workspace.schedule.searchPlaceholder")}
      />
      {renderFieldFooter?.("workingHoursId")}

      <RadioGroupField
        description={t("workspace.direction.label")}
        disabled={isDisabled("scheduleDirection")}
        name="scheduleDirection"
        options={directionOptions}
      />
      {renderFieldFooter?.("scheduleDirection")}

      <RadioGroupField
        disabled={isDisabled("defaultMode")}
        label={t("workspace.defaultMode.label")}
        name="defaultMode"
        options={defaultModeOptions}
      />
      {renderFieldFooter?.("defaultMode")}
    </>
  )
}
