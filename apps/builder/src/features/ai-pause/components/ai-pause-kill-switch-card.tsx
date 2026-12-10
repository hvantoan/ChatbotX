"use client"

import { TextareaField } from "@inboxos.io/ui/components/form/textarea-field"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@inboxos.io/ui/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@inboxos.io/ui/components/ui/alert-dialog"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@inboxos.io/ui/components/ui/card"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BotOffIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { useForm } from "react-hook-form"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { maxPerPage } from "@/lib/shared-request"

type AiPauseKillSwitchCardProps = {
  workspaceId: string
  /** Owner/admin without a support session. Everyone else must not see it. */
  canManage: boolean
}

type KillSwitchFormValues = { reason: string }

function formatWhen(
  value: Date | string | null | undefined,
  format: ReturnType<typeof useFormatter>,
  fallback: string,
): string {
  if (!value) {
    return fallback
  }
  return format.dateTime(value instanceof Date ? value : new Date(value), {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
  })
}

/**
 * The workspace kill switch: one control, an optional reason kept in the audit
 * log, and — the moment it is on — who turned it off, when and why. Turning it
 * back on asks first; turning it off does not, because stopping the AI is the
 * deliberate direction and the reason field is right there.
 *
 * Members return `null` before anything renders: the procedures are
 * owner/admin-only, so showing a disabled control they cannot use would only
 * promise something the API refuses.
 */
export function AiPauseKillSwitchCard({
  workspaceId,
  canManage,
}: AiPauseKillSwitchCardProps) {
  const t = useTranslations("aiPause.settings")
  const tActions = useTranslations("actions")
  const format = useFormatter()
  const queryClient = useQueryClient()
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false)

  const killSwitchQuery = useQuery(
    orpc.aiPauseAPIs.getKillSwitch.queryOptions({
      input: { workspaceId },
      enabled: canManage,
      // Another admin may flip it while this screen is open.
      refetchInterval: 60_000,
      retry: false,
    }),
  )

  const form = useForm<KillSwitchFormValues>({ defaultValues: { reason: "" } })

  const invalidateAiPause = () =>
    queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })

  /**
   * Write the answer into the cache before invalidating: the requirement is to
   * show who/when/why immediately, and the invalidated refetch would otherwise
   * leave the card on the previous state for one round trip.
   */
  const seedKillSwitch = (
    value: Awaited<ReturnType<typeof client.aiPauseAPIs.getKillSwitch>>,
  ) =>
    queryClient.setQueryData(
      orpc.aiPauseAPIs.getKillSwitch.queryOptions({ input: { workspaceId } })
        .queryKey,
      value,
    )

  const enableMutation = useMutation({
    mutationFn: (reason: string) =>
      client.aiPauseAPIs.enableKillSwitch({
        workspaceId,
        reason: reason.trim() || undefined,
      }),
    onSuccess: (written) => {
      seedKillSwitch(written)
      invalidateAiPause()
      form.reset({ reason: "" })
      toast.success(t("killSwitch.enabledToast"))
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("errors.killSwitchFailed"),
      )
    },
  })

  const disableMutation = useMutation({
    mutationFn: () => client.aiPauseAPIs.disableKillSwitch({ workspaceId }),
    onSuccess: (written) => {
      setConfirmDisableOpen(false)
      seedKillSwitch(written)
      invalidateAiPause()
      toast.success(t("killSwitch.disabledToast"))
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("errors.killSwitchFailed"),
      )
    },
  })

  const enabledByUserId = killSwitchQuery.data?.enabledByUserId ?? null
  // The switch stores an actor id; the roster is the only place a name is
  // available, and a missing name falls back to a label instead of a raw id.
  const membersQuery = useQuery(
    orpc.workspaceMembersAPI.listWorkspaceMembersAuthenticatedAPI.queryOptions({
      input: { workspaceId, page: 1, perPage: maxPerPage },
      enabled: canManage && Boolean(enabledByUserId),
      retry: false,
    }),
  )

  if (!canManage) {
    return null
  }

  const killSwitch = killSwitchQuery.data
  const isEnabled = killSwitch?.enabled === true
  const actor =
    membersQuery.data?.data.find((member) => member.userId === enabledByUserId)
      ?.user.name ?? t("killSwitch.unknownActor")
  const isMutating = enableMutation.isPending || disableMutation.isPending

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("killSwitch.title")}</CardTitle>
        <p className="text-muted-foreground text-sm">
          {t("killSwitch.description")}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {isEnabled ? (
          <Alert variant="destructive">
            <BotOffIcon aria-hidden />
            <AlertTitle>{t("killSwitch.on")}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              <p className="text-xs">
                {t("killSwitch.meta", {
                  actor,
                  time: formatWhen(
                    killSwitch?.enabledAt,
                    format,
                    t("killSwitch.unknownTime"),
                  ),
                })}
              </p>
              {killSwitch?.reason && (
                <p className="text-xs">
                  {t("killSwitch.reasonLine", { reason: killSwitch.reason })}
                </p>
              )}
              <Button
                onClick={() => setConfirmDisableOpen(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("killSwitch.disable")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <Form {...form}>
            <form
              className="flex max-w-xl flex-col gap-4"
              onSubmit={form.handleSubmit((values) =>
                enableMutation.mutate(values.reason),
              )}
            >
              <p className="text-muted-foreground text-sm">
                {t("killSwitch.off")}
              </p>
              <TextareaField
                description={t("killSwitch.reasonHint")}
                disabled={isMutating}
                label={t("killSwitch.reasonLabel")}
                name="reason"
                placeholder={t("killSwitch.reasonPlaceholder")}
              />
              <div className="flex justify-end">
                <Button
                  disabled={isMutating || !killSwitch}
                  type="submit"
                  variant="destructive"
                >
                  {enableMutation.isPending && (
                    <Loader2Icon aria-hidden className="animate-spin" />
                  )}
                  {t("killSwitch.enable")}
                </Button>
              </div>
            </form>
          </Form>
        )}

        <AlertDialog
          onOpenChange={setConfirmDisableOpen}
          open={confirmDisableOpen}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("killSwitch.disableTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("killSwitch.disableDescription")}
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
                disabled={disableMutation.isPending}
                onClick={() => disableMutation.mutate()}
                size="sm"
                type="button"
              >
                {disableMutation.isPending && (
                  <Loader2Icon aria-hidden className="animate-spin" />
                )}
                {t("killSwitch.disableConfirm")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  )
}
