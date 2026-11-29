"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon, MessageSquarePlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"

/**
 * The caller's sessions, newest first. One page at a time: `nextCursor` loads
 * the next page instead of growing the request.
 */
export function MasterAgentSessionList({
  workspaceId,
  activeSessionId,
  onSelect,
  onNewSession,
}: {
  workspaceId: string
  activeSessionId: string | null
  onSelect: (sessionId: string) => void
  onNewSession: () => void
}) {
  const t = useTranslations("masterAgent")
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1) ?? null

  const listSession = orpc.masterAgentAPIs.listMasterAgentSessionsAPI
  const sessions = useQuery(
    listSession.queryOptions({
      input: { workspaceId, cursor: cursor ?? undefined, limit: 20 },
    }),
  )

  const items = sessions.data?.sessions ?? []

  return (
    <div className="flex min-h-0 flex-col gap-2 border-b p-2">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-xs">{t("sessions.title")}</p>
        <Button onClick={onNewSession} size="sm" type="button" variant="ghost">
          <MessageSquarePlusIcon data-icon="inline-start" />
          {t("sessions.new")}
        </Button>
      </div>

      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {sessions.isPending ? (
          <Loader2Icon className="animate-spin self-center" />
        ) : null}
        {sessions.isSuccess && items.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("sessions.empty")}</p>
        ) : null}
        {items.map((session) => (
          <button
            className={cn(
              "flex flex-col items-start gap-0.5 rounded-md px-2 py-1 text-left text-xs hover:bg-muted",
              session.sessionId === activeSessionId && "bg-muted",
            )}
            key={session.sessionId}
            onClick={() => onSelect(session.sessionId)}
            type="button"
          >
            <span className="line-clamp-1">
              {session.preview || t("sessions.untitled")}
            </span>
            <span className="text-muted-foreground">
              {session.lastMessageAt.toLocaleString()}
              {session.pendingActionCount > 0
                ? ` · ${t("sessions.pendingCount", { count: session.pendingActionCount })}`
                : ""}
            </span>
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2">
        <Button
          disabled={cursors.length === 0}
          onClick={() => setCursors((current) => current.slice(0, -1))}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("sessions.newer")}
        </Button>
        <Button
          disabled={!sessions.data?.nextCursor}
          onClick={() =>
            setCursors((current) => [
              ...current,
              sessions.data?.nextCursor as string,
            ])
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("sessions.older")}
        </Button>
      </div>
    </div>
  )
}
