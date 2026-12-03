"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"

/**
 * The caller's sessions, newest first. One page at a time: `nextCursor` loads
 * the next page instead of growing the request. The keyword is owned by the
 * sheet, which re-keys this component when it changes so the paging cursor
 * starts over instead of continuing the previous search's page chain.
 */
export function MasterAgentSessionList({
  workspaceId,
  activeSessionId,
  q,
  onSelect,
}: {
  workspaceId: string
  activeSessionId: string | null
  /** Case-insensitive keyword matching session messages; empty lists all. */
  q: string
  onSelect: (sessionId: string) => void
}) {
  const t = useTranslations("masterAgent")
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1) ?? null

  const listSession = orpc.masterAgentAPIs.listMasterAgentSessionsAPI
  const sessions = useQuery(
    listSession.queryOptions({
      input: {
        workspaceId,
        q: q || undefined,
        cursor: cursor ?? undefined,
        limit: 20,
      },
    }),
  )

  const items = sessions.data?.sessions ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-4">
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {sessions.isPending ? (
          <Loader2Icon className="animate-spin self-center" />
        ) : null}
        {sessions.isSuccess && items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {q ? t("sessions.noMatch") : t("sessions.empty")}
          </p>
        ) : null}
        {sessions.isError ? (
          <p className="text-muted-foreground text-sm">
            {q ? t("sessions.searchFailed") : t("sessions.loadFailed")}
          </p>
        ) : null}
        {items.map((session) => (
          <button
            className={cn(
              "flex flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
              session.sessionId === activeSessionId && "bg-muted",
            )}
            key={session.sessionId}
            onClick={() => onSelect(session.sessionId)}
            type="button"
          >
            <span className="line-clamp-1">
              {session.preview || t("sessions.untitled")}
            </span>
            <span className="text-muted-foreground text-xs">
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
