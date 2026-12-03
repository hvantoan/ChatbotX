"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { HistoryIcon, Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { MasterAgentPageContext } from "../lib/page-context"
import { useMasterAgentPanelStore } from "../provider/panel-store"
import { MasterAgentChat } from "./master-agent-chat"
import { MasterAgentHistorySheet } from "./master-agent-history-sheet"
import { MasterAgentSetupGuide } from "./master-agent-setup-guide"

/**
 * The chat panel behind the floating launcher: the conversation fills the
 * body, the history lives behind the header's history button, and a
 * full-screen mode covers long turns. It renders nothing while closed, so the
 * panel's query hooks only exist once somebody opens it.
 */
export function MasterAgentPanel({
  workspaceId,
  ready,
  canManage,
  context,
}: {
  workspaceId: string
  ready: boolean
  canManage: boolean
  context: MasterAgentPageContext | null
}) {
  const t = useTranslations("masterAgent")
  const {
    open,
    expanded,
    activeSessionId,
    setOpen,
    setExpanded,
    setActiveSessionId,
  } = useMasterAgentPanelStore()
  const [historyOpen, setHistoryOpen] = useState(false)

  if (!open) {
    return null
  }

  return (
    <div
      aria-label={t("title")}
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden border bg-background shadow-2xl",
        expanded
          ? "inset-0"
          : "right-4 bottom-20 h-[min(640px,80vh)] w-[min(440px,calc(100vw-2rem))] rounded-xl",
      )}
      role="dialog"
    >
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <p className="font-medium text-sm">{t("title")}</p>
        <div className="flex items-center gap-1">
          {ready ? (
            <Button
              aria-label={t("sessions.open")}
              onClick={() => setHistoryOpen(true)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <HistoryIcon />
            </Button>
          ) : null}
          <Button
            aria-label={expanded ? t("panel.collapse") : t("panel.expand")}
            onClick={() => setExpanded(!expanded)}
            size="icon"
            type="button"
            variant="ghost"
          >
            {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
          <Button
            aria-label={t("panel.close")}
            onClick={() => {
              // The panel renders nothing while closed but keeps its state, so
              // the sheet must not reopen with the popup.
              setHistoryOpen(false)
              setOpen(false)
            }}
            size="icon"
            type="button"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
      </div>

      {ready ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            <MasterAgentChat
              context={context}
              onSessionChange={setActiveSessionId}
              sessionId={activeSessionId}
              workspaceId={workspaceId}
            />
          </div>
          <MasterAgentHistorySheet
            activeSessionId={activeSessionId}
            onNewSession={() => setActiveSessionId(null)}
            onOpenChange={setHistoryOpen}
            onSelect={setActiveSessionId}
            open={historyOpen}
            workspaceId={workspaceId}
          />
        </>
      ) : (
        <MasterAgentSetupGuide
          canManage={canManage}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}
