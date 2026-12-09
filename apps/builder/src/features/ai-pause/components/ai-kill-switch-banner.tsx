"use client"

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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BotOffIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { useNow } from "@/hooks/use-now"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { maxPerPage } from "@/lib/shared-request"
import {
  effectiveAiPause,
  useConversationAiPause,
} from "../hooks/use-conversation-ai-pause"

type AiKillSwitchBannerProps = {
  workspaceId: string
  /** Owner/admin: reads the switch and may turn it off. */
  canManage: boolean
  /**
   * The conversation on screen. A member who is not an admin cannot read the
   * switch (its procedure is owner/admin only), so their banner is driven by
   * the conversation's effective state — the resolver ranks `kill_switch`
   * above every other source, so the badge and the banner agree.
   */
  conversationId?: string | null
}

/**
 * Workspace-wide "the AI is off" banner. It is deliberately not dismissible:
 * hiding it would hide the fact that no AI answers anywhere in the workspace.
 * Admin and member paths read different procedures, so each gets its own
 * component rather than one component branching on every render decision.
 */
export function AiKillSwitchBanner(props: AiKillSwitchBannerProps) {
  return props.canManage ? (
    <AdminKillSwitchBanner workspaceId={props.workspaceId} />
  ) : (
    <MemberKillSwitchBanner
      conversationId={props.conversationId}
      workspaceId={props.workspaceId}
    />
  )
}

function BannerShell({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 pt-3">
      <Alert
        className="border-destructive/40 bg-destructive/5"
        variant="destructive"
      >
        <BotOffIcon aria-hidden />
        {children}
      </Alert>
    </div>
  )
}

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

/** Who, when and why — plus the action to start the AI again. */
function AdminKillSwitchBanner({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const format = useFormatter()
  const queryClient = useQueryClient()
  const [confirmOpen, setConfirmOpen] = useState(false)

  const killSwitch = useQuery(
    orpc.aiPauseAPIs.getKillSwitch.queryOptions({
      input: { workspaceId },
      // Another admin may flip it while this screen is open.
      refetchInterval: 60_000,
      retry: false,
    }),
  )
  const enabledByUserId = killSwitch.data?.enabledByUserId ?? null
  // The switch stores the actor's id; the roster is the only place a name is
  // available, and a missing name falls back to a generic label rather than
  // showing a raw id.
  const members = useQuery(
    orpc.workspaceMembersAPI.listWorkspaceMembersAuthenticatedAPI.queryOptions({
      input: { workspaceId, page: 1, perPage: maxPerPage },
      enabled: Boolean(enabledByUserId),
      retry: false,
    }),
  )

  const disableMutation = useMutation({
    mutationFn: () => client.aiPauseAPIs.disableKillSwitch({ workspaceId }),
    onSuccess: () => {
      setConfirmOpen(false)
      toast.success(t("aiPause.killSwitch.resumed"))
      queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("aiPause.errors.killSwitchFailed"),
      )
    },
  })

  if (!killSwitch.data?.enabled) {
    return null
  }

  const actor =
    members.data?.data.find((member) => member.userId === enabledByUserId)?.user
      .name ?? t("aiPause.killSwitch.unknownActor")

  return (
    <BannerShell>
      <AlertTitle>{t("aiPause.killSwitch.title")}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p>{t("aiPause.killSwitch.description")}</p>
        <p className="text-xs">
          {t("aiPause.killSwitch.meta", {
            actor,
            time: formatWhen(
              killSwitch.data.enabledAt,
              format,
              t("aiPause.killSwitch.unknownTime"),
            ),
          })}
        </p>
        {killSwitch.data.reason && (
          <p className="text-xs">
            {t("aiPause.killSwitch.reasonLine", {
              reason: killSwitch.data.reason,
            })}
          </p>
        )}
        <Button
          className="w-fit"
          onClick={() => setConfirmOpen(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("aiPause.killSwitch.disable")}
        </Button>
        <AlertDialog onOpenChange={setConfirmOpen} open={confirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("aiPause.killSwitch.disableTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("aiPause.killSwitch.disableDescription")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                render={
                  <Button size="sm" type="button" variant="outline">
                    {t("actions.cancel")}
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
                {t("aiPause.killSwitch.disableConfirm")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </AlertDescription>
    </BannerShell>
  )
}

/**
 * Read-only for everyone else. The switch's own procedure is owner/admin only,
 * so a member learns the fact from the resolver: `kill_switch` outranks every
 * other pause source, and with no conversation on screen there is nothing to
 * resolve — see the CB-71 handoff for that gap.
 */
function MemberKillSwitchBanner({
  workspaceId,
  conversationId,
}: {
  workspaceId: string
  conversationId?: string | null
}) {
  const t = useTranslations()
  const nowMs = useNow(60_000)
  const conversationState = useConversationAiPause(
    workspaceId,
    conversationId ?? "",
    { enabled: Boolean(conversationId) },
  )

  const enabled = Boolean(
    conversationState.data &&
      effectiveAiPause(conversationState.data, nowMs).reason === "kill_switch",
  )
  if (!enabled) {
    return null
  }

  return (
    <BannerShell>
      <AlertTitle>{t("aiPause.killSwitch.title")}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p>{t("aiPause.killSwitch.description")}</p>
        <p className="text-xs">{t("aiPause.killSwitch.readOnlyHint")}</p>
      </AlertDescription>
    </BannerShell>
  )
}
