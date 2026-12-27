import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { AITab } from "@/features/ai-hub/ai-hub-breadcrumb"
import { AiStyleDashboard } from "@/features/ai-style/components/ai-style-dashboard"
import { listAllConnectedInboxes } from "@/features/inboxes/queries"

type AiStylePageProps = {
  params: Promise<{ workspaceId: string }>
}

export default async function AiStylePage(props: AiStylePageProps) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const connected = await listAllConnectedInboxes({ workspaceId })
  const inboxes = connected.data.map((inbox) => ({
    id: inbox.id,
    name: inbox.name,
    channelType: inbox.channel,
  }))

  return (
    <div className="space-y-6">
      <AITab />
      <AiStyleDashboard inboxes={inboxes} workspaceId={workspaceId} />
    </div>
  )
}
