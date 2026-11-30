"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { Maximize2Icon, Minimize2Icon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { MasterAgentPageContext } from "../lib/page-context"
import { useMasterAgentPanelStore } from "../provider/panel-store"
import { MasterAgentChat } from "./master-agent-chat"
import { MasterAgentSessionList } from "./master-agent-session-list"
import { MasterAgentSetupGuide } from "./master-agent-setup-guide"

/**
 * The chat panel behind the floating launcher: sessions on top, the chat below,
 * and a full-screen mode for long turns. It renders nothing while closed, so
 * the panel's query hooks only exist once somebody opens it.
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
            onClick={() => setOpen(false)}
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
          <MasterAgentSessionList
            activeSessionId={activeSessionId}
            onNewSession={() => setActiveSessionId(null)}
            onSelect={setActiveSessionId}
            workspaceId={workspaceId}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <MasterAgentChat
              context={context}
              onSessionChange={setActiveSessionId}
              sessionId={activeSessionId}
              workspaceId={workspaceId}
            />
          </div>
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
