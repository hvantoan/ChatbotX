"use client"

import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { useQuery } from "@tanstack/react-query"
import { SparklesIcon } from "lucide-react"
import dynamic from "next/dynamic"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { buildMasterAgentPageContext } from "../lib/page-context"
import { useMasterAgentPanelStore } from "../provider/panel-store"

// The panel (and the chat it carries) is not in the initial bundle: only the
// round button is, and the chunk loads the first time somebody opens it.
const MasterAgentPanel = dynamic(
  () =>
    import("./master-agent-panel").then((module) => module.MasterAgentPanel),
  { ssr: false },
)

const PENDING_BADGE_POLL_MS = 30_000

/**
 * The floating Master Agent entry point on every workspace page. Visibility is
 * decided server-side (`resolveMasterAgentLauncherState`): a member needs the
 * `masterAgentUse` permission and a ready agent, a manager also sees it while
 * it still needs configuring.
 */
export function MasterAgentLauncher({
  workspaceId,
  ready,
  canManage,
}: {
  workspaceId: string
  ready: boolean
  canManage: boolean
}) {
  const t = useTranslations("masterAgent")
  const pathname = usePathname()
  const { open, setOpen } = useMasterAgentPanelStore()
  const context = buildMasterAgentPageContext(pathname)

  const pending = useQuery({
    ...orpc.masterAgentAPIs.countMasterAgentPendingActionsAPI.queryOptions({
      input: { workspaceId },
    }),
    enabled: ready && !open,
    refetchInterval: open ? false : PENDING_BADGE_POLL_MS,
    // A badge is not worth a request from a background tab.
    refetchIntervalInBackground: false,
  })
  const pendingCount = pending.data?.count ?? 0

  return (
    <>
      <Button
        aria-label={t("launcher.open")}
        className="fixed right-4 bottom-4 z-40 size-12 rounded-full shadow-lg"
        onClick={() => setOpen(!open)}
        size="icon"
        type="button"
      >
        <SparklesIcon />
        {pendingCount > 0 ? (
          <Badge
            className="absolute -top-1 -right-1 size-5 justify-center rounded-full p-0 text-[10px]"
            variant="destructive"
          >
            {pendingCount}
          </Badge>
        ) : null}
      </Button>
      <MasterAgentPanel
        canManage={canManage}
        context={context}
        ready={ready}
        workspaceId={workspaceId}
      />
    </>
  )
}
