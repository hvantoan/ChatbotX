import {
  aiProviderHealthService,
  masterAgentService,
  workspaceAiModelService,
} from "@inboxos.io/business"
import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { requireAiProvidersManageAccess } from "@/features/ai-providers/lib/access"
import { MasterAgentConfigForm } from "@/features/master-agent/components/master-agent-config-form"
import { requireMasterAgentPageAccess } from "@/features/master-agent/lib/access"

/**
 * Settings → Master Agent. Every member may read the tab (the chat itself is
 * gated by `masterAgentUse`), but only `masterAgentManage` may save — enforced
 * by the API the form posts to.
 */
export default async function SettingsMasterAgentPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const access = await requireMasterAgentPageAccess(workspaceId)
  const t = await getTranslations()

  let canManageAiProviders = false
  try {
    requireAiProvidersManageAccess(access.targetWorkspaceMember.permissions)
    canManageAiProviders = true
  } catch {
    canManageAiProviders = false
  }

  const [config, overview, models] = await Promise.all([
    masterAgentService.getConfigView({ workspaceId }),
    aiProviderHealthService.getOverview({ workspaceId }),
    workspaceAiModelService.list({ workspaceId }),
  ])

  const enabledModels = models.filter((model) => model.enabled)

  return (
    <div className="flex flex-col gap-6 pb-20">
      <div>
        <h2 className="font-medium text-sm">{t("masterAgent.config.title")}</h2>
        <p className="text-muted-foreground text-sm">
          {t("masterAgent.config.description")}
        </p>
      </div>
      <MasterAgentConfigForm
        canManageAiProviders={canManageAiProviders}
        configuredProviders={overview.providers}
        initialConfig={config}
        initialModels={enabledModels}
        workspaceId={workspaceId}
      />
    </div>
  )
}
