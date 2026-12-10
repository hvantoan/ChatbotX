"use client"

import { AI_PAUSE_DEFAULTS } from "@inboxos.io/database/partials"
import { Autocomplete } from "@inboxos.io/ui/components/form/autocomplete"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@inboxos.io/ui/components/ui/alert-dialog"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@inboxos.io/ui/components/ui/card"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { Label } from "@inboxos.io/ui/components/ui/label"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { InfoIcon, Loader2Icon, RotateCcwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useForm, useFormState } from "react-hook-form"
import { toast } from "sonner"
import { useInboxes } from "@/features/inboxes/provider/inbox-hook"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  AI_PAUSE_SETTING_FIELDS,
  type AiPauseChannelSettingsPayload,
  type AiPauseSettingField,
  type AiPauseSettingsFormValues,
  aiPauseSettingsFormValues,
  buildChannelSettingsPayload,
  countOverrides,
  findStaleScheduleId,
  hasPayload,
  isFieldOverridden,
} from "../lib/settings"
import { AiPauseSettingsFields } from "./ai-pause-settings-fields"
import { AiPauseStaleScheduleWarning } from "./ai-pause-stale-schedule-warning"

type AiPauseChannelSettingsCardProps = {
  workspaceId: string
  /** Owner/admin without a support session: everyone else sees it read-only. */
  canEdit: boolean
}

const FALLBACK_VALUES: AiPauseSettingsFormValues = {
  ...AI_PAUSE_DEFAULTS,
  workingHoursId: null,
}

/**
 * One channel's overrides. The form shows the values that *apply* to the
 * channel and marks each field as inherited or overridden, so an admin never
 * has to guess which screen owns a value. Editing a field writes that field
 * only; "reset to inherit" writes `null` for that one, and "reset all" clears
 * the whole row through `clearChannelSettings`.
 */
export function AiPauseChannelSettingsCard({
  workspaceId,
  canEdit,
}: AiPauseChannelSettingsCardProps) {
  const t = useTranslations("aiPause.settings")
  const tActions = useTranslations("actions")
  const queryClient = useQueryClient()
  const [inboxId, setInboxId] = useState<string | null>(null)
  const [resetting, setResetting] = useState<AiPauseSettingField[]>([])
  const [confirmResetAll, setConfirmResetAll] = useState(false)

  const inboxesQuery = useInboxes(workspaceId, { enabled: canEdit })
  const inboxOptions = useMemo(
    () =>
      (inboxesQuery.data ?? []).map((inbox) => ({
        label: inbox.name,
        value: inbox.id,
      })),
    [inboxesQuery.data],
  )

  const schedulesQuery = useQuery(
    orpc.workingHoursAPI.listWorkingHoursOptionsWorkspaceAuthAPI.queryOptions({
      input: { workspaceId },
      select: (response) => response.data,
      retry: false,
    }),
  )
  const scheduleOptions = useMemo(
    () =>
      (schedulesQuery.data ?? []).map((schedule) => ({
        label: schedule.name,
        value: schedule.id,
      })),
    [schedulesQuery.data],
  )
  const scheduleIds = useMemo(
    () => (schedulesQuery.data ?? []).map((schedule) => schedule.id),
    [schedulesQuery.data],
  )

  const channelQuery = useQuery(
    orpc.aiPauseAPIs.getChannelSettings.queryOptions({
      input: { workspaceId, inboxId: inboxId ?? "" },
      enabled: canEdit && Boolean(inboxId),
      retry: false,
    }),
  )
  // The workspace row is both "where an inherited value comes from" and the
  // value a reset reveals before it is saved.
  const workspaceQuery = useQuery(
    orpc.aiPauseAPIs.getWorkspaceSettings.queryOptions({
      input: { workspaceId },
      enabled: canEdit,
      retry: false,
    }),
  )

  const form = useForm<AiPauseSettingsFormValues>({
    defaultValues: FALLBACK_VALUES,
  })

  const applyValues = useCallback(
    (
      field: AiPauseSettingField,
      values: AiPauseSettingsFormValues,
      dirty = false,
    ) => {
      const options = { shouldDirty: dirty }
      switch (field) {
        case "staffReplyAutoPauseEnabled":
          form.setValue(
            "staffReplyAutoPauseEnabled",
            values.staffReplyAutoPauseEnabled,
            options,
          )
          break
        case "staffReplyAutoPauseMinutes":
          form.setValue(
            "staffReplyAutoPauseMinutes",
            values.staffReplyAutoPauseMinutes,
            options,
          )
          break
        case "workingHoursId":
          form.setValue("workingHoursId", values.workingHoursId, options)
          break
        case "scheduleDirection":
          form.setValue("scheduleDirection", values.scheduleDirection, options)
          break
        default:
          form.setValue("defaultMode", values.defaultMode, options)
      }
    },
    [form],
  )

  // Opening a channel resets the whole form. A later refetch only syncs fields
  // the admin is not editing, so inherited values stay truthful without
  // discarding unsaved edits.
  const loadedInboxId = useRef<string | null>(null)
  useEffect(() => {
    if (!(inboxId && channelQuery.data)) {
      return
    }
    const nextValues = aiPauseSettingsFormValues(channelQuery.data.settings)
    if (loadedInboxId.current !== inboxId) {
      loadedInboxId.current = inboxId
      form.reset(nextValues)
      setResetting([])
      return
    }

    form.reset(nextValues, { keepDirtyValues: true })
    const inherited = workspaceQuery.data?.settings
    if (inherited) {
      const currentValues = form.getValues()
      for (const field of resetting) {
        if (currentValues[field] !== inherited[field]) {
          applyValues(field, inherited)
        }
      }
    }
  }, [
    applyValues,
    channelQuery.data,
    form,
    inboxId,
    resetting,
    workspaceQuery.data,
  ])

  const invalidateAiPause = () =>
    queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })

  const saveMutation = useMutation({
    mutationFn: (next: AiPauseChannelSettingsPayload) =>
      client.aiPauseAPIs.setChannelSettings({
        workspaceId,
        inboxId: inboxId ?? "",
        ...next,
      }),
    onSuccess: (saved) => {
      loadedInboxId.current = inboxId
      form.reset(aiPauseSettingsFormValues(saved.settings))
      setResetting([])
      invalidateAiPause()
      toast.success(t("saved"))
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("errors.saveFailed"),
      )
    },
  })

  const resetAllMutation = useMutation({
    mutationFn: () =>
      client.aiPauseAPIs.clearChannelSettings({
        workspaceId,
        inboxId: inboxId ?? "",
      }),
    onSuccess: (saved) => {
      setConfirmResetAll(false)
      loadedInboxId.current = inboxId
      form.reset(aiPauseSettingsFormValues(saved.settings))
      setResetting([])
      invalidateAiPause()
      toast.success(t("channel.resetAllDone"))
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("errors.saveFailed"),
      )
    },
  })

  const selectInbox = (next: string) => {
    loadedInboxId.current = null
    setResetting([])
    form.reset(FALLBACK_VALUES)
    setInboxId(next)
  }

  const resetFieldToInherit = (field: AiPauseSettingField) => {
    setResetting((current) =>
      current.includes(field) ? current : [...current, field],
    )
    const inherited = workspaceQuery.data?.settings
    if (inherited) {
      // Show what applies once the override is gone, instead of leaving the
      // value that is about to be deleted on screen.
      applyValues(field, inherited)
    }
  }

  const undoReset = (field: AiPauseSettingField) => {
    setResetting((current) => current.filter((entry) => entry !== field))
    const savedSettings = channelQuery.data?.settings
    if (savedSettings) {
      // Not dirty: undoing a queued reset restores the saved value, and an
      // otherwise untouched form should not offer a save that writes nothing.
      applyValues(field, savedSettings)
    }
  }

  const values = form.watch()
  const { dirtyFields } = useFormState({ control: form.control })
  const editedFields = AI_PAUSE_SETTING_FIELDS.filter(
    (field) => dirtyFields[field],
  )
  const overrides = channelQuery.data?.overrides
  const payload =
    canEdit && channelQuery.data
      ? buildChannelSettingsPayload({
          values,
          editedFields,
          resetting,
        })
      : {}
  const canSave =
    canEdit &&
    Boolean(channelQuery.data) &&
    hasPayload(payload) &&
    !saveMutation.isPending
  const staleScheduleId = findStaleScheduleId({
    workingHoursId: values.workingHoursId,
    scheduleIds: schedulesQuery.isSuccess ? scheduleIds : undefined,
  })
  const staleScheduleIsChannelOverride = overrides
    ? isFieldOverridden(overrides, "workingHoursId")
    : false
  const overrideCount = overrides ? countOverrides(overrides) : 0
  const pickerId = "ai-pause-channel"

  const renderFieldFooter = (field: AiPauseSettingField): ReactNode => {
    if (resetting.includes(field)) {
      return (
        <div className="-mt-3 flex flex-wrap items-center gap-2">
          <Badge className="border-transparent bg-muted text-muted-foreground">
            {t("channel.resetPending")}
          </Badge>
          <Button
            onClick={() => undoReset(field)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("channel.undoReset")}
          </Button>
        </div>
      )
    }
    if (!(overrides && isFieldOverridden(overrides, field))) {
      return (
        <div className="-mt-3 flex flex-wrap items-center gap-2">
          <Badge className="border-transparent bg-muted text-muted-foreground">
            {t("channel.source.inherited")}
          </Badge>
          <span className="text-muted-foreground text-xs">
            {t("channel.source.inheritedHint")}
          </span>
        </div>
      )
    }
    return (
      <div className="-mt-3 flex flex-wrap items-center gap-2">
        <Badge className="border-transparent bg-info/10 text-info">
          {t("channel.source.overridden")}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {t("channel.source.overriddenHint")}
        </span>
        <Button
          onClick={() => resetFieldToInherit(field)}
          size="sm"
          type="button"
          variant="ghost"
        >
          <RotateCcwIcon aria-hidden />
          {t("channel.resetField")}
        </Button>
      </div>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("channel.title")}</CardTitle>
        <p className="text-muted-foreground text-sm">
          {t("channel.description")}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex max-w-xl flex-col gap-2">
          <Label htmlFor={pickerId}>{t("channel.picker.label")}</Label>
          <Autocomplete
            ariaLabel={t("channel.picker.label")}
            emptyText={t("channel.picker.emptyText")}
            id={pickerId}
            onValueChange={selectInbox}
            options={inboxOptions}
            placeholder={t("channel.picker.placeholder")}
            searchPlaceholder={t("channel.picker.searchPlaceholder")}
            value={inboxId ?? undefined}
          />
        </div>

        {inboxesQuery.isSuccess && inboxOptions.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("channel.picker.noChannels")}
          </p>
        )}

        {!inboxId && inboxOptions.length > 0 && (
          <p className="text-muted-foreground text-sm">
            {t("channel.picker.empty")}
          </p>
        )}

        {inboxId && channelQuery.isPending && (
          <p className="flex items-center gap-2 text-muted-foreground text-sm">
            <Loader2Icon aria-hidden className="size-4 animate-spin" />
            {t("channel.loading")}
          </p>
        )}

        {inboxId && channelQuery.data && (
          <Form {...form}>
            <form
              className="flex flex-col gap-6"
              onSubmit={(event) => {
                event.preventDefault()
                if (canSave) {
                  saveMutation.mutate(payload)
                }
              }}
            >
              <p className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
                <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>{t("inheritanceNote")}</span>
              </p>

              <fieldset
                className="flex max-w-xl flex-col gap-6"
                disabled={!canEdit || saveMutation.isPending}
              >
                <AiPauseSettingsFields
                  disabledFields={resetting}
                  renderFieldFooter={renderFieldFooter}
                  scheduleOptions={scheduleOptions}
                  scheduleWarning={
                    staleScheduleId ? (
                      <AiPauseStaleScheduleWarning
                        onClear={
                          staleScheduleIsChannelOverride
                            ? () => resetFieldToInherit("workingHoursId")
                            : undefined
                        }
                      />
                    ) : undefined
                  }
                />
              </fieldset>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {overrideCount > 0 && (
                  <Button
                    disabled={!canEdit || resetAllMutation.isPending}
                    onClick={() => setConfirmResetAll(true)}
                    type="button"
                    variant="outline"
                  >
                    {t("channel.resetAll")}
                  </Button>
                )}
                <Button disabled={!canSave} type="submit">
                  {saveMutation.isPending && (
                    <Loader2Icon aria-hidden className="animate-spin" />
                  )}
                  {t("channel.save")}
                </Button>
              </div>
            </form>
          </Form>
        )}

        <AlertDialog onOpenChange={setConfirmResetAll} open={confirmResetAll}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("channel.resetAllTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("channel.resetAllDescription")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                render={
                  <Button size="sm" type="button" variant="outline">
                    {tActions("cancel")}
                  </Button>
                }
              />
              <Button
                disabled={resetAllMutation.isPending}
                onClick={() => resetAllMutation.mutate()}
                size="sm"
                type="button"
              >
                {resetAllMutation.isPending && (
                  <Loader2Icon aria-hidden className="animate-spin" />
                )}
                {t("channel.resetAllConfirm")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}
