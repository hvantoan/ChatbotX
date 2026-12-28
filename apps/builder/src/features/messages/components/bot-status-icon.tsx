"use client"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inboxos.io/ui/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import { QueryClientContext } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  BotIcon,
  BotOffIcon,
  Loader2Icon,
  RotateCcwIcon,
  SparklesIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useContext, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { isConversationActive } from "@/features/conversations/utils/bot-state"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  type AiFallbackActivity,
  formatAiFallbackActivity,
  getAiFallbackActivity,
} from "../lib/ai-fallback-content"
import { useConversationAiTurnActive } from "./ai-turn-status-indicator"

const DRAFT_REFRESH_DELAYS_MS = [2500, 6000, 12_000]

export type ConversationBotStatus =
  | { kind: "replying" }
  | { kind: "error"; activity: AiFallbackActivity }
  | { kind: "active" }
  | { kind: "off" }

/**
 * Xác định trạng thái hiển thị của bot theo thứ tự ưu tiên:
 * đang trả lời > đang lỗi (và bot đã dừng) > đang bật > đang tắt.
 */
export function resolveConversationBotStatus(input: {
  conversation: Pick<ListConversationItemResource, "botEnabled" | "botResumeAt">
  isReplying: boolean
  fallbackActivity: AiFallbackActivity | undefined
}): ConversationBotStatus {
  if (input.isReplying) {
    return { kind: "replying" }
  }
  const active = isConversationActive(input.conversation)
  if (!active && input.fallbackActivity) {
    return { kind: "error", activity: input.fallbackActivity }
  }
  return active ? { kind: "active" } : { kind: "off" }
}

const NON_ERROR_LABEL_KEY = {
  replying: "messages.botStatus.replying",
  active: "messages.botStatus.active",
  off: "messages.botStatus.off",
} as const

function renderBotStatusIcon(
  kind: ConversationBotStatus["kind"],
  className?: string,
) {
  switch (kind) {
    case "replying":
      return (
        <BotIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 animate-pulse text-info", className)}
        />
      )
    case "error":
      return (
        <AlertTriangleIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-destructive", className)}
        />
      )
    case "active":
      return (
        <BotIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 text-success", className)}
        />
      )
    default:
      return (
        <BotOffIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/60",
            className,
          )}
        />
      )
  }
}

export function BotStatusIcon({
  conversation,
  className,
  interactive = false,
  workspaceId,
  isEnablingBot = false,
  onEnableBot,
}: {
  conversation: Pick<
    ListConversationItemResource,
    "id" | "botEnabled" | "botResumeAt" | "messages"
  >
  className?: string
  interactive?: boolean
  workspaceId?: string
  isEnablingBot?: boolean
  onEnableBot?: () => void
}) {
  const t = useTranslations()
  const queryClient = useContext(QueryClientContext)
  const [isGenerating, setIsGenerating] = useState(false)
  const timersRef = useRef<number[]>([])
  const isReplying = useConversationAiTurnActive(conversation.id)
  const latestThreadMessage = useChatStore((state) =>
    state.activeConversationId === conversation.id && state.messages.length > 0
      ? state.messages.at(-1)
      : undefined,
  )

  useEffect(
    () => () => {
      for (const timer of timersRef.current) {
        window.clearTimeout(timer)
      }
      timersRef.current = []
    },
    [],
  )

  const latestMessage = latestThreadMessage ?? conversation.messages?.[0]
  const fallbackActivity = getAiFallbackActivity(
    latestMessage?.contentAttributes,
  )
  const status = resolveConversationBotStatus({
    conversation,
    isReplying,
    fallbackActivity,
  })

  const label =
    status.kind === "error"
      ? formatAiFallbackActivity(status.activity, t)
      : t(NON_ERROR_LABEL_KEY[status.kind])

  const scheduleDraftRefresh = () => {
    if (!(queryClient && workspaceId)) {
      return
    }
    const queryKey = orpc.aiPauseAPIs.getLatestDraft.queryOptions({
      input: { workspaceId, conversationId: conversation.id },
    }).queryKey
    queryClient.invalidateQueries({ queryKey })
    for (const delay of DRAFT_REFRESH_DELAYS_MS) {
      const timer = window.setTimeout(() => {
        queryClient.invalidateQueries({ queryKey })
      }, delay)
      timersRef.current.push(timer)
    }
  }

  const handleRetryDraft = async () => {
    if (!workspaceId || isGenerating) {
      return
    }
    setIsGenerating(true)
    try {
      const result = await client.aiPauseAPIs.generateDraft({
        workspaceId,
        conversationId: conversation.id,
      })
      if (result.queued) {
        toast.success(t("messages.aiFallbackActivity.draftQueued"))
        scheduleDraftRefresh()
      } else {
        toast.info(
          t("messages.aiFallbackActivity.draftCooldown", {
            seconds: result.cooldownSeconds,
          }),
        )
      }
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("messages.aiFallbackActivity.draftFailed"),
      )
    } finally {
      setIsGenerating(false)
    }
  }

  const canRetryDraft = Boolean(workspaceId)
  const canOpenErrorMenu =
    interactive && status.kind === "error" && (canRetryDraft || onEnableBot)

  if (canOpenErrorMenu) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              aria-label={label}
              className="inline-flex shrink-0 cursor-pointer items-center rounded p-0.5 hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-bot-status={status.kind}
              title={label}
              type="button"
            >
              {renderBotStatusIcon(status.kind, className)}
            </button>
          }
        />
        <DropdownMenuContent align="start" className="w-64">
          <div className="border-b px-2 py-1.5 text-muted-foreground text-xs">
            {label}
          </div>
          {canRetryDraft && (
            <DropdownMenuItem
              disabled={isGenerating}
              onClick={handleRetryDraft}
            >
              {isGenerating ? (
                <Loader2Icon aria-hidden className="animate-spin" />
              ) : (
                <SparklesIcon aria-hidden />
              )}
              {t("messages.botStatus.retryDraft")}
            </DropdownMenuItem>
          )}
          {onEnableBot && (
            <DropdownMenuItem disabled={isEnablingBot} onClick={onEnableBot}>
              <RotateCcwIcon aria-hidden />
              {t("messages.botStatus.enableBot")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={label}
            className="inline-flex shrink-0 items-center"
            data-bot-status={status.kind}
            role="img"
          >
            {renderBotStatusIcon(status.kind, className)}
          </span>
        }
      />
      <TooltipContent align="center" side="top">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
