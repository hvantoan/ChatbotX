"use client"

import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { ComboboxField } from "@inboxos.io/ui/components/form/combobox-field"
import { InputNumberField } from "@inboxos.io/ui/components/form/input-number-field"
import type { SelectOption } from "@inboxos.io/ui/components/form/select-field"
import { FormControl, FormField } from "@inboxos.io/ui/components/ui/form"
import { Switch } from "@inboxos.io/ui/components/ui/switch"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useMemo } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import type {
  AiPauseSettingField,
  AiPauseSettingsFormValues,
} from "../lib/settings"
import { AiPauseOptionCards } from "./ai-pause-option-cards"

type AiPauseSettingsFieldsProps = {
  /** `workingHours.list` options for the schedule picker. */
  scheduleOptions: SelectOption[]
  /** Where "Manage working hours" points; hidden when absent. */
  manageSchedulesHref?: string
  disabled?: boolean
  /** Fields that are queued for a reset: they cannot be edited until saved. */
  disabledFields?: readonly AiPauseSettingField[]
  /**
   * Rendered above the schedule picker: the stale-schedule warning needs to sit
   * where the admin sees the broken value, not at the top of the screen.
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
 * One rule: title and description on the left, an optional control (the
 * switch that turns the rule on) aligned on the right, its options below. Every
 * rule uses the same block so the screen reads as one aligned column. Minimal
 * UI (DESIGN.md §1.1): rules are sections on the page background divided by a
 * rule line, not boxed in cards.
 */
function AiPauseRuleBlock({
  title,
  description,
  action,
  children,
}: {
  title: string
  description: string
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className="flex flex-col gap-4 py-6 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-6">
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold text-sm">{title}</h3>
          <p className="text-muted-foreground text-sm">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/**
 * The five AI pause fields, grouped into the three situations an admin decides
 * on: a staff member joins the chat, working hours, and how a new conversation
 * starts. Shared by the workspace and the channel screen so the two can never
 * drift in label, bound or option order. It reads and writes react-hook-form
 * only; each screen owns its own save.
 */
export function AiPauseSettingsFields({
  scheduleOptions,
  manageSchedulesHref,
  disabled = false,
  disabledFields,
  scheduleWarning,
  renderFieldFooter,
}: AiPauseSettingsFieldsProps) {
  const t = useTranslations("aiPause.settings")
  const form = useFormContext<AiPauseSettingsFormValues>()
  const isDisabled = (field: AiPauseSettingField) =>
    disabled || (disabledFields?.includes(field) ?? false)

  const staffReplyEnabled = useWatch({
    control: form.control,
    name: "staffReplyAutoPauseEnabled",
  })
  const workingHoursId = useWatch({
    control: form.control,
    name: "workingHoursId",
  })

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
    <div className="flex flex-col divide-y">
      <AiPauseRuleBlock
        action={
          <FormField
            control={form.control}
            name="staffReplyAutoPauseEnabled"
            render={({ field }) => (
              <FormControl>
                <Switch
                  aria-label={t("workspace.staffReplyEnabled.label")}
                  checked={field.value ?? false}
                  disabled={isDisabled("staffReplyAutoPauseEnabled")}
                  onCheckedChange={field.onChange}
                />
              </FormControl>
            )}
          />
        }
        description={t("workspace.staffReplyEnabled.description")}
        title={t("workspace.staffReplyEnabled.label")}
      >
        {renderFieldFooter?.("staffReplyAutoPauseEnabled")}
        <InputNumberField
          description={t("workspace.staffReplyMinutes.description")}
          disabled={
            isDisabled("staffReplyAutoPauseMinutes") || !staffReplyEnabled
          }
          formItemClassName="max-w-xs"
          label={t("workspace.staffReplyMinutes.label")}
          max={AI_PAUSE_MAX_MINUTES}
          min={0}
          name="staffReplyAutoPauseMinutes"
          required
        />
        {renderFieldFooter?.("staffReplyAutoPauseMinutes")}
      </AiPauseRuleBlock>

      <AiPauseRuleBlock
        description={t("workspace.schedule.description")}
        title={t("workspace.schedule.label")}
      >
        {scheduleWarning}
        <div className="flex flex-col gap-2">
          <ComboboxField
            allowClear
            className="max-w-xs"
            clearLabel={t("workspace.schedule.clearLabel")}
            disabled={isDisabled("workingHoursId")}
            emptyText={t("workspace.schedule.emptyText")}
            emptyValue={null}
            label={t("workspace.schedule.pickerLabel")}
            name="workingHoursId"
            options={scheduleOptions}
            placeholder={t("workspace.schedule.placeholder")}
            required
            searchPlaceholder={t("workspace.schedule.searchPlaceholder")}
          />
          {manageSchedulesHref && (
            <Link
              className="w-fit font-medium text-primary text-sm hover:underline"
              href={manageSchedulesHref}
            >
              {t("workspace.schedule.manage")}
            </Link>
          )}
        </div>
        {renderFieldFooter?.("workingHoursId")}
        <AiPauseOptionCards
          disabled={isDisabled("scheduleDirection") || !workingHoursId}
          label={t("workspace.direction.label")}
          name="scheduleDirection"
          options={directionOptions}
        />
        {renderFieldFooter?.("scheduleDirection")}
      </AiPauseRuleBlock>

      <AiPauseRuleBlock
        description={t("workspace.defaultMode.description")}
        title={t("workspace.defaultMode.label")}
      >
        <AiPauseOptionCards
          disabled={isDisabled("defaultMode")}
          label={t("workspace.defaultMode.label")}
          name="defaultMode"
          options={defaultModeOptions}
        />
        {renderFieldFooter?.("defaultMode")}
      </AiPauseRuleBlock>
    </div>
  )
}
