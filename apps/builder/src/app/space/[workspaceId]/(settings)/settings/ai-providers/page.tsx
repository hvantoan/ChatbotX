import {
  aiDefaultsService,
  aiProviderHealthService,
} from "@inboxos.io/business"
import { getIdFromParams } from "@inboxos.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AiDefaultsForm } from "@/features/ai-providers/components/ai-defaults-form"
import { ProviderHealthPanel } from "@/features/ai-providers/components/provider-health-panel"
import { requireAiProvidersPageAccess } from "@/features/ai-providers/lib/access"
import { listIntegrationOpenaiCompatible } from "@/features/integration-openai-compatible/queries"

/**
 * Settings → AI Providers index. Providers themselves are routes (the layout's
 * accordion); this page holds the two workspace-wide model lists every AI
 * feature falls back to.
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

  const [defaults, integrations, overview] = await Promise.all([
    aiDefaultsService.get(workspaceId),
    listIntegrationOpenaiCompatible({ workspaceId }),
    aiProviderHealthService.getOverview({ workspaceId }),
  ])

  return (
    <div className="flex flex-col gap-8 pb-20">
      <div>
        <h1 className="font-semibold text-xl">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>
      <ProviderHealthPanel overview={overview} workspaceId={workspaceId} />
      <section className="flex flex-col gap-4">
        <h2 className="font-medium text-sm">{t("defaults.title")}</h2>
        <AiDefaultsForm
          initialDefaults={defaults}
          integrations={integrations}
          workspaceId={workspaceId}
        />
      </section>
    </div>
  )
}
