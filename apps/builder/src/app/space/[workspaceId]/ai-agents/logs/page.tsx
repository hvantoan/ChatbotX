import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { BotLogsDashboard } from "@/features/ai-agents/components/bot-logs-dashboard"
import { AITab } from "@/features/ai-hub/ai-hub-breadcrumb"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"

/**
 * Trang quan sát bot đặt ngoài route group `(ai)` để người vận hành vẫn mở
 * được lịch sử lỗi khi workspace mất hoặc tắt hết AI provider.
 */
export default async function AIAgentsLogsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const userAndWorkspace = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!userAndWorkspace) {
    return notFound()
  }

  const { permissions } = userAndWorkspace.targetWorkspaceMember
  if (
    !(
      hasWorkspacePermission(permissions, "flows") ||
      hasWorkspacePermission(permissions, "analytics")
    )
  ) {
    return notFound()
  }

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone

  return (
    <div className="space-y-6">
      <AITab />
      <BotLogsDashboard timezone={timezone} workspaceId={workspaceId} />
    </div>
  )
}
