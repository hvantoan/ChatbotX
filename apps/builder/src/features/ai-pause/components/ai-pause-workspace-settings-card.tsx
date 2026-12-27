"use client"

import { AI_PAUSE_DEFAULTS } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useRef } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  type AiPauseSettingsFormValues,
  aiPauseSettingsFormValues,
  findStaleScheduleId,
} from "../lib/settings"
import { AiPauseSettingsFields } from "./ai-pause-settings-fields"
import { AiPauseStaleScheduleWarning } from "./ai-pause-stale-schedule-warning"

type AiPauseWorkspaceSettingsCardProps = {
  workspaceId: string
  /** Owner/admin without a support session: everyone else sees it read-only. */
  canEdit: boolean
}

const FALLBACK_VALUES: AiPauseSettingsFormValues = {
  ...AI_PAUSE_DEFAULTS,
  workingHoursId: null,
}

/**
 * Workspace defaults: what a conversation without its own pause state does,
 * how long a staff reply keeps the AI quiet, and which schedule (in which
 * direction) drives the pause. Channels inherit every one of these values
 * until they override a field, which is what the note under the header says.
 */
export function AiPauseWorkspaceSettingsCard({
  workspaceId,
  canEdit,
}: AiPauseWorkspaceSettingsCardProps) {
  const t = useTranslations("aiPause.settings")
  const queryClient = useQueryClient()

  const settingsQuery = useQuery(
    orpc.aiPauseAPIs.getWorkspaceSettings.queryOptions({
      input: { workspaceId },
      retry: false,
    }),
  )
  const schedulesQuery = useQuery(
    orpc.workingHoursAPI.listWorkingHoursOptionsWorkspaceAuthAPI.queryOptions({
      input: { workspaceId },
      select: (response) => response.data,
      retry: false,
    }),
  )

  const form = useForm<AiPauseSettingsFormValues>({
    defaultValues: FALLBACK_VALUES,
  })
  // Load the saved row once. Re-resetting on every refetch would discard edits
  // in progress; the save below is what refreshes the form afterwards.
  const loadedSavedSettings = useRef(false)
  useEffect(() => {
    if (!settingsQuery.data || loadedSavedSettings.current) {
      return
    }
    loadedSavedSettings.current = true
    form.reset(aiPauseSettingsFormValues(settingsQuery.data.settings))
  }, [settingsQuery.data, form])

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

  const invalidateAiPause = () =>
    queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })

  const saveMutation = useMutation({
    mutationFn: (values: AiPauseSettingsFormValues) =>
      client.aiPauseAPIs.setWorkspaceSettings({ workspaceId, ...values }),
    onSuccess: (saved) => {
      form.reset(aiPauseSettingsFormValues(saved))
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

  const selectedScheduleId = form.watch("workingHoursId")
  const staleScheduleId = findStaleScheduleId({
    workingHoursId: selectedScheduleId,
    scheduleIds: schedulesQuery.isSuccess ? scheduleIds : undefined,
  })
  const canSave =
    canEdit &&
    Boolean(settingsQuery.data) &&
    form.formState.isDirty &&
    !saveMutation.isPending

  return (
    <Form {...form}>
      <form
        aria-labelledby="ai-pause-workspace-title"
        className="flex flex-col gap-4"
        onSubmit={form.handleSubmit((values) => saveMutation.mutate(values))}
      >
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-base" id="ai-pause-workspace-title">
            {t("workspace.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("workspace.description")} {t("inheritanceNote")}
            {settingsQuery.data?.isConfigured === false && (
              <> {t("notConfigured")}</>
            )}
          </p>
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-muted-foreground text-xs">
            {t("copilotHint")}{" "}
            <Link
              className="font-medium text-primary hover:underline"
              href={`/space/${workspaceId}/ai-style`}
            >
              {t("copilotStyleLink")}
            </Link>
            {" · "}
            <Link
              className="font-medium text-primary hover:underline"
              href={`/space/${workspaceId}/inbox`}
            >
              {t("copilotInboxLink")}
            </Link>
          </p>
        </div>

        <fieldset
          className="flex flex-col gap-4"
          // Disabled until the saved row is here: editing the built-in
          // defaults first would be wiped by the load that follows.
          disabled={
            !canEdit || settingsQuery.isPending || saveMutation.isPending
          }
        >
          <AiPauseSettingsFields
            disabled={
              !canEdit || settingsQuery.isPending || saveMutation.isPending
            }
            manageSchedulesHref={`/space/${workspaceId}/settings/inbox-teams`}
            scheduleOptions={scheduleOptions}
            scheduleWarning={
              staleScheduleId ? (
                <AiPauseStaleScheduleWarning
                  onClear={() =>
                    form.setValue("workingHoursId", null, {
                      shouldDirty: true,
                    })
                  }
                />
              ) : undefined
            }
          />
        </fieldset>

        <div className="flex justify-end">
          <Button disabled={!canSave} type="submit">
            {saveMutation.isPending && (
              <Loader2Icon aria-hidden className="animate-spin" />
            )}
            {t("save")}
          </Button>
        </div>
      </form>
    </Form>
  )
}
