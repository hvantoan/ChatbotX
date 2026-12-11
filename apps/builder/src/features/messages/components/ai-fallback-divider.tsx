"use client"

import { TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type AiFallbackActivity,
  formatAiFallbackActivity,
} from "../lib/ai-fallback-content"

/**
 * Centered, muted notice that the AI could not answer and the conversation was
 * handed to the team. Inbox-only: `MessageItem` never renders it for the guest
 * Webchat widget, and the worker never sends the row to a channel.
 */
export function AiFallbackDivider({
  activity,
}: {
  activity: AiFallbackActivity
}) {
  const t = useTranslations()

  return (
    <span className="flex items-center justify-center gap-1 text-muted-foreground text-xs">
      <TriangleAlertIcon aria-hidden className="size-3.5" />
      {formatAiFallbackActivity(activity, t)}
    </span>
  )
}
