"use client"

import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { badgeVariants } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inboxos.io/ui/components/ui/dropdown-menu"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { Label } from "@inboxos.io/ui/components/ui/label"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  ChevronDownIcon,
  PauseIcon,
  PlayIcon,
  SparklesIcon,
  TimerIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useNow } from "@/hooks/use-now"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  type AiPauseReason,
  type EffectiveAiPauseState,
  effectiveAiPause,
  useConversationAiPause,
} from "../hooks/use-conversation-ai-pause"

/** Exhaustive reason → badge label (skill rule: no unconstrained dynamic keys). */
const REASON_LABEL_KEY: Record<AiPauseReason, string> = {
  kill_switch: "aiPause.badge.killSwitch",
  schedule: "aiPause.badge.schedule",
  conversation: "aiPause.badge.paused",
  channel_default: "aiPause.badge.channelDefault",
  workspace_default: "aiPause.badge.workspaceDefault",
}

/**
 * Reasons no conversation-level write can beat: the resolver ranks both above
 * the conversation's own state, so offering pause/resume would be a lie.
 */
const BLOCKED_LABEL_KEY: Partial<Record<AiPauseReason, string>> = {
  kill_switch: "aiPause.menu.blockedByKillSwitch",
  schedule: "aiPause.menu.blockedBySchedule",
}

/**
 * Defaults a conversation write *can* override: resuming writes
 * `running_override`, which the resolver ranks above both, so the menu
 * explains where the pause comes from and still offers the actions.
 */
const OVERRIDABLE_LABEL_KEY: Partial<Record<AiPauseReason, string>> = {
  channel_default: "aiPause.menu.overrideChannelDefault",
  workspace_default: "aiPause.menu.overrideWorkspaceDefault",
}

/** The badge's own label, exhaustive over every resolver answer. */
function reasonLabelKey(state: EffectiveAiPauseState): string {
  if (!state.paused) {
    return "aiPause.badge.running"
  }
  return state.reason ? REASON_LABEL_KEY[state.reason] : "aiPause.badge.paused"
}

/** Paused-by-kill-switch is the only "danger" state; everything else warns. */
function badgeTone(state: EffectiveAiPauseState): string {
  if (!state.paused) {
    return "border-transparent bg-success/10 text-success"
  }
  if (state.reason === "kill_switch") {
    return "border-transparent bg-destructive/10 text-destructive"
  }
  return "border-transparent bg-warning/10 text-warning"
}

type PauseInput =
  | { workspaceId: string; conversationId: string; mode: "indefinite" }
  | {
      workspaceId: string
      conversationId: string
      mode: "timed"
      durationMinutes: number
    }
  | {
      workspaceId: string
      conversationId: string
      mode: "timed"
      untilEndOfDay: true
    }

type AiPauseBadgeProps = {
  workspaceId: string
  conversationId: string
  /**
   * Defaults to true: reaching the inbox already requires the same
   * `contacts` access the server guard checks, so the menu is enabled for
   * everyone who can see the composer; a refused write still surfaces as a
   * toast. Pass false to render the read-only badge.
   */
  canPause?: boolean
}

/**
 * The conversation's AI state in the thread header: a text-bearing badge
 * (never colour-only) that opens the pause menu when the conversation's own
 * state is what decides. Higher sources are explained read-only instead of
 * offering actions that cannot win against them.
 */
export function AiPauseBadge({
  workspaceId,
  conversationId,
  canPause = true,
}: AiPauseBadgeProps) {
  const t = useTranslations()
  const format = useFormatter()
  const queryClient = useQueryClient()
  const nowMs = useNow(1000)
  const { data } = useConversationAiPause(workspaceId, conversationId)
  const [customOpen, setCustomOpen] = useState(false)
  const [customMinutes, setCustomMinutes] = useState("60")

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })

  const onActionError = (error: unknown) => {
    toast.error(
      error instanceof Error && error.message
        ? error.message
        : t("aiPause.errors.actionFailed"),
    )
  }

  const pauseMutation = useMutation({
    mutationFn: (input: PauseInput) =>
      client.aiPauseAPIs.setConversationPause(input),
    onSuccess: invalidate,
    onError: onActionError,
  })
  const resumeMutation = useMutation({
    mutationFn: () =>
      client.aiPauseAPIs.resumeConversation({ workspaceId, conversationId }),
    onSuccess: () => {
      // Resume resolves every pending draft server-side. Update the shared
      // latest-draft cache before the invalidation round-trip so text already
      // sitting in the composer immediately drops its draft attribution.
      const latestDraftQueryKey = orpc.aiPauseAPIs.getLatestDraft.queryOptions({
        input: { workspaceId, conversationId },
      }).queryKey
      queryClient.setQueryData(latestDraftQueryKey, { draft: null })
      invalidate()
    },
    onError: onActionError,
  })

  if (!data) {
    return null
  }

  const effective = effectiveAiPause(data, nowMs)
  const reasonLabel = t(reasonLabelKey(effective))
  const resumeText = effective.resumeAtMs
    ? ` · ${t("aiPause.badge.resumeAt", {
        time: format.dateTime(new Date(effective.resumeAtMs), {
          hour: "2-digit",
          minute: "2-digit",
        }),
      })}`
    : ""
  const label = `${reasonLabel}${resumeText}`
  const tone = badgeTone(effective)
  const badgeClassName = cn(
    badgeVariants({ variant: "outline" }),
    tone,
    "max-w-full gap-1",
  )
  const badgeContent = (
    <>
      <SparklesIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
      {canPause && <ChevronDownIcon aria-hidden className="size-3 shrink-0" />}
    </>
  )

  if (!canPause) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="inline-flex min-w-0 max-w-full">
              <span className={badgeClassName}>{badgeContent}</span>
            </span>
          }
        />
        <TooltipContent>{t("aiPause.menu.noPermission")}</TooltipContent>
      </Tooltip>
    )
  }

  const blockedKey = effective.paused
    ? effective.reason && BLOCKED_LABEL_KEY[effective.reason]
    : null
  const overrideNoteKey = effective.paused
    ? effective.reason && OVERRIDABLE_LABEL_KEY[effective.reason]
    : null
  const isMutating = pauseMutation.isPending || resumeMutation.isPending
  const parsedMinutes = Number.parseInt(customMinutes, 10)
  const customMinutesValid =
    Number.isInteger(parsedMinutes) &&
    parsedMinutes >= 1 &&
    parsedMinutes <= AI_PAUSE_MAX_MINUTES

  const pauseFor = (input: PauseInput) => pauseMutation.mutate(input)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              aria-label={label}
              className={cn(badgeClassName, "cursor-pointer hover:opacity-80")}
              type="button"
            >
              {badgeContent}
            </button>
          }
        />
        <DropdownMenuContent align="start" className="w-72">
          {blockedKey ? (
            <div className="px-2 py-1.5 text-muted-foreground text-sm">
              {t(blockedKey)}
            </div>
          ) : (
            <>
              {overrideNoteKey && (
                <div className="border-b px-2 py-1.5 text-muted-foreground text-xs">
                  {t(overrideNoteKey)}
                </div>
              )}
              {effective.paused && (
                <DropdownMenuItem
                  disabled={isMutating}
                  onClick={() => resumeMutation.mutate()}
                >
                  <PlayIcon aria-hidden />
                  {t("aiPause.menu.resumeNow")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() =>
                  pauseFor({ workspaceId, conversationId, mode: "indefinite" })
                }
              >
                <PauseIcon aria-hidden />
                {t("aiPause.menu.pauseIndefinitely")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() =>
                  pauseFor({
                    workspaceId,
                    conversationId,
                    mode: "timed",
                    durationMinutes: 15,
                  })
                }
              >
                <PauseIcon aria-hidden />
                {t("aiPause.menu.pause15Minutes")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() =>
                  pauseFor({
                    workspaceId,
                    conversationId,
                    mode: "timed",
                    durationMinutes: 60,
                  })
                }
              >
                <PauseIcon aria-hidden />
                {t("aiPause.menu.pause1Hour")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() =>
                  pauseFor({
                    workspaceId,
                    conversationId,
                    mode: "timed",
                    durationMinutes: 240,
                  })
                }
              >
                <PauseIcon aria-hidden />
                {t("aiPause.menu.pause4Hours")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() =>
                  pauseFor({
                    workspaceId,
                    conversationId,
                    mode: "timed",
                    untilEndOfDay: true,
                  })
                }
              >
                <PauseIcon aria-hidden />
                {t("aiPause.menu.pauseUntilEndOfDay")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isMutating}
                onClick={() => setCustomOpen(true)}
              >
                <TimerIcon aria-hidden />
                {t("aiPause.menu.pauseCustom")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog onOpenChange={setCustomOpen} open={customOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("aiPause.customDuration.title")}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="ai-pause-custom-minutes">
              {t("aiPause.customDuration.minutes")}
            </Label>
            <Input
              id="ai-pause-custom-minutes"
              inputMode="numeric"
              min={1}
              onChange={(event) => setCustomMinutes(event.target.value)}
              type="number"
              value={customMinutes}
            />
          </div>
          <DialogFooter>
            <Button
              onClick={() => setCustomOpen(false)}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={!customMinutesValid || isMutating}
              onClick={() => {
                pauseFor({
                  workspaceId,
                  conversationId,
                  mode: "timed",
                  durationMinutes: parsedMinutes,
                })
                setCustomOpen(false)
              }}
              type="button"
            >
              {t("aiPause.customDuration.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
