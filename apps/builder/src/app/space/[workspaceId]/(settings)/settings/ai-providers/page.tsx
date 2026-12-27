import {
  aiDefaultsService,
  aiProviderHealthService,
  workspaceAiModelService,
} from "@inboxos.io/business"
import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AiDefaultsForm } from "@/features/ai-providers/components/ai-defaults-form"
import { ConnectedProvidersCard } from "@/features/ai-providers/components/connected-providers-card"
import { requireAiProvidersPageAccess } from "@/features/ai-providers/lib/access"

/**
 * Trang cấu hình thống nhất Settings → AI Providers (Approach A).
 */
export default async function AiProvidersSettingsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  await requireAiProvidersPageAccess(workspaceId)
  const t = await getTranslations("aiProviders")

  const [defaults, overview, models] = await Promise.all([
    aiDefaultsService.get(workspaceId),
    aiProviderHealthService.getOverview({ workspaceId }),
    workspaceAiModelService.list({ workspaceId }),
  ])

  const enabledModels = models.filter((model) => model.enabled)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1 border-border border-b pb-4">
        <h1 className="font-semibold text-xl tracking-tight">{t("title")}</h1>
        <p className="text-muted-foreground text-xs">{t("description")}</p>
      </div>
      <AiDefaultsForm
        configuredProviders={overview.providers}
        initialDefaults={defaults}
        initialModels={enabledModels}
        workspaceId={workspaceId}
      />
      <ConnectedProvidersCard
        initialModels={models}
        overview={overview}
        workspaceId={workspaceId}
      />
    </div>
  )
}
