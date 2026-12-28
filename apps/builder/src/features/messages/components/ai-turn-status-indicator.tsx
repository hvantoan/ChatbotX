"use client"

import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { SparklesIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { AI_TURN_STATUS_TTL_MS } from "@/features/chat/store/chat-store"
import { useChatStore } from "@/features/chat/store/chat-store-provider"

/**
 * Theo dõi trạng thái AI đang xử lý của một hội thoại và tự động xoá sau TTL
 * 60 giây phòng trường hợp sự kiện `finished` bị mất khi rớt mạng.
 */
export function useConversationAiTurnActive(
  conversationId: string | null | undefined,
): boolean {
  const entry = useChatStore((state) =>
    conversationId ? state.aiTurnStatuses[conversationId] : undefined,
  )
  const clearExpiredAiTurnStatuses = useChatStore(
    (state) => state.clearExpiredAiTurnStatuses,
  )

  useEffect(() => {
    if (!entry) {
      return
    }
    const remainingMs = entry.startedAt + AI_TURN_STATUS_TTL_MS - Date.now()
    if (remainingMs <= 0) {
      clearExpiredAiTurnStatuses()
      return
    }
    const timer = window.setTimeout(() => {
      clearExpiredAiTurnStatuses()
    }, remainingMs)
    return () => window.clearTimeout(timer)
  }, [entry, clearExpiredAiTurnStatuses])

  if (!entry) {
    return false
  }
  return Date.now() - entry.startedAt < AI_TURN_STATUS_TTL_MS
}

export function AiTurnStatusChip({
  conversationId,
}: {
  conversationId: string
}) {
  const t = useTranslations()
  const active = useConversationAiTurnActive(conversationId)

  if (!active) {
    return null
  }

  return (
    <Badge
      className="shrink-0 gap-1 border-transparent bg-info/10 text-info"
      variant="outline"
    >
      <SparklesIcon aria-hidden className="size-3 animate-pulse" />
      <span>{t("messages.aiTurnStatus.replying")}</span>
    </Badge>
  )
}

export function AiTurnTypingBubble({
  conversationId,
}: {
  conversationId: string | null
}) {
  const t = useTranslations()
  const active = useConversationAiTurnActive(conversationId)

  if (!active) {
    return null
  }

  return (
    <div
      aria-live="polite"
      className="flex items-center justify-start px-1 pt-1 pb-2"
    >
      <div className="inline-flex items-center gap-2 rounded-2xl border bg-muted/60 px-3 py-2 text-muted-foreground text-xs">
        <span aria-hidden className="inline-flex items-center gap-1">
          <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
          <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
          <span className="size-1.5 animate-bounce rounded-full bg-current" />
        </span>
        <span>{t("messages.aiTurnStatus.thinking")}</span>
      </div>
    </div>
  )
}
