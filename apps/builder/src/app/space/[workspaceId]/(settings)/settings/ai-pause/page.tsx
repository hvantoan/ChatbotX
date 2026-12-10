import { isWorkspaceAdminMember } from "@inboxos.io/business/workspace-member/predicates"
import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AiPauseChannelsTable } from "@/features/ai-pause/components/ai-pause-channels-table"
import { AiPauseKillSwitchCard } from "@/features/ai-pause/components/ai-pause-kill-switch-card"
import { AiPauseWorkspaceSettingsCard } from "@/features/ai-pause/components/ai-pause-workspace-settings-card"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"

/**
 * Settings → AI pause. Laid out around the question an admin comes here with,
 * "when may the AI reply?": the current state and the emergency stop first,
 * then the workspace rules as situations, then every channel and whether it
 * follows those rules — every value the inbox badge and the resolver read.
 *
 * The settings layout already requires `superAdmin`; the capability is still
 * resolved here because a platform support session may open the workspace
 * without being its admin, and every write must stay disabled for that session.
 */
export default async function SettingsAiPausePage(props: {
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

  const t = await getTranslations("aiPause.settings")
  const canManage =
    isWorkspaceAdminMember(userAndWorkspace.targetWorkspaceMember) &&
    !userAndWorkspace.isSupportSession

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 pb-20">
      <div className="flex flex-col gap-1">
        <h1 className="font-semibold text-xl">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <AiPauseKillSwitchCard canManage={canManage} workspaceId={workspaceId} />
      <AiPauseWorkspaceSettingsCard
        canEdit={canManage}
        workspaceId={workspaceId}
      />
      <AiPauseChannelsTable canEdit={canManage} workspaceId={workspaceId} />
    </div>
  )
}
