"use client"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import { AlertTriangleIcon, BotIcon, BotOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { isConversationActive } from "@/features/conversations/utils/bot-state"
import {
  type AiFallbackActivity,
  formatAiFallbackActivity,
  getAiFallbackActivity,
} from "../lib/ai-fallback-content"
import { useConversationAiTurnActive } from "./ai-turn-status-indicator"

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
}: {
  conversation: Pick<
    ListConversationItemResource,
    "id" | "botEnabled" | "botResumeAt" | "messages"
  >
  className?: string
}) {
  const t = useTranslations()
  const isReplying = useConversationAiTurnActive(conversation.id)
  const latestThreadMessage = useChatStore((state) =>
    state.activeConversationId === conversation.id && state.messages.length > 0
      ? state.messages.at(-1)
      : undefined,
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
