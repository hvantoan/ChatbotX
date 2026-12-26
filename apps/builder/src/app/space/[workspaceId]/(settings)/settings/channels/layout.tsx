import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { listAllConnectedInboxes } from "@/features/inboxes/queries"
import { resolveVisibleChannels } from "@/lib/workspace/resolve-visible-channels"
import { ChannelsAccordionShell } from "./channels-accordion-shell"

type SettingsChannelsLayoutProps = {
  readonly children?: ReactNode
  readonly params: Promise<{ workspaceId: string }>
}

export default async function SettingsChannelsLayout(
  props: SettingsChannelsLayoutProps,
) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const [visibleChannels, connectedInboxes] = await Promise.all([
    resolveVisibleChannels(workspaceId),
    listAllConnectedInboxes({ workspaceId }),
  ])
  if (!visibleChannels) {
    return notFound()
  }

  const connectedCounts: Record<string, number> = {}
  for (const inbox of connectedInboxes.data) {
    connectedCounts[inbox.channel] = (connectedCounts[inbox.channel] ?? 0) + 1
  }

  return (
    <ChannelsAccordionShell
      connectedCounts={connectedCounts}
      visibleChannels={visibleChannels}
    >
      {props.children}
    </ChannelsAccordionShell>
  )
}
