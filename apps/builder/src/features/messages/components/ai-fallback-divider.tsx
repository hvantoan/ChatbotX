"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { QueryClientContext } from "@tanstack/react-query"
import { Loader2Icon, SparklesIcon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useContext, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import {
  type AiFallbackActivity,
  formatAiFallbackActivity,
} from "../lib/ai-fallback-content"

const DRAFT_REFRESH_DELAYS_MS = [2500, 6000, 12_000]

/**
 * Thông báo nội bộ khi AI gặp lỗi hoặc dừng bất thường, kèm nút "Tạo nháp AI"
 * để nhân viên chủ động yêu cầu AI soạn bản nháp chờ duyệt (không tự gửi ra kênh).
 */
export function AiFallbackDivider({
  activity,
  workspaceId,
  conversationId,
}: {
  activity: AiFallbackActivity
  workspaceId?: string
  conversationId?: string
}) {
  const t = useTranslations()
  const queryClient = useContext(QueryClientContext)
  const [isGenerating, setIsGenerating] = useState(false)
  const timersRef = useRef<number[]>([])

  useEffect(
    () => () => {
      for (const timer of timersRef.current) {
        window.clearTimeout(timer)
      }
      timersRef.current = []
    },
    [],
  )

  const scheduleDraftRefresh = () => {
    if (!(queryClient && workspaceId && conversationId)) {
      return
    }
    const queryKey = orpc.aiPauseAPIs.getLatestDraft.queryOptions({
      input: { workspaceId, conversationId },
    }).queryKey
    queryClient.invalidateQueries({ queryKey })
    for (const delay of DRAFT_REFRESH_DELAYS_MS) {
      const timer = window.setTimeout(() => {
        queryClient.invalidateQueries({ queryKey })
      }, delay)
      timersRef.current.push(timer)
    }
  }

  const handleGenerateDraft = async () => {
    if (!(workspaceId && conversationId) || isGenerating) {
      return
    }
    setIsGenerating(true)
    try {
      const result = await client.aiPauseAPIs.generateDraft({
        workspaceId,
        conversationId,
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

  const canGenerateDraft = Boolean(workspaceId && conversationId)

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <span className="flex items-center justify-center gap-1 text-muted-foreground text-xs">
        <TriangleAlertIcon aria-hidden className="size-3.5" />
        {formatAiFallbackActivity(activity, t)}
      </span>
      {canGenerateDraft && (
        <Button
          className="h-6 gap-1 px-2 text-xs"
          disabled={isGenerating}
          onClick={handleGenerateDraft}
          size="sm"
          type="button"
          variant="outline"
        >
          {isGenerating ? (
            <Loader2Icon aria-hidden className="size-3 animate-spin" />
          ) : (
            <SparklesIcon aria-hidden className="size-3" />
          )}
          <span>{t("messages.aiFallbackActivity.generateDraft")}</span>
        </Button>
      )}
    </div>
  )
}
