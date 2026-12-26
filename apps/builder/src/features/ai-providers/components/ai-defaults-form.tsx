"use client"

import type { AiProviderHealthEntry } from "@inboxos.io/business"
import type { AIAgentProviderModels } from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { orpc } from "@/lib/orpc/query"
import {
  buildConfiguredAiSources,
  MultiModelAutocomplete,
} from "./multi-model-autocomplete"

export type WorkspaceAiDefaultsData = {
  classifyModels: unknown[]
  llmModels: unknown[]
}

const serializeModels = (models: AIAgentProviderModels): string =>
  JSON.stringify(models)

/**
 * Card 3 vùng (header / body 2 cột / footer có trạng thái isDirty) cấu hình
 * 2 danh sách model mặc định theo thứ tự fallback của workspace.
 */
export function AiDefaultsForm({
  workspaceId,
  initialDefaults,
  configuredProviders = [],
  initialModels,
}: {
  workspaceId: string
  initialDefaults: WorkspaceAiDefaultsData
  configuredProviders?: readonly AiProviderHealthEntry[]
  initialModels?: WorkspaceAiModelModel[]
}) {
  const t = useTranslations("aiProviders")
  const tFields = useTranslations()
  const queryClient = useQueryClient()
  const initialClassify =
    (initialDefaults.classifyModels as AIAgentProviderModels) ?? []
  const initialLlm = (initialDefaults.llmModels as AIAgentProviderModels) ?? []

  const [classifyModels, setClassifyModels] =
    useState<AIAgentProviderModels>(initialClassify)
  const [llmModels, setLlmModels] = useState<AIAgentProviderModels>(initialLlm)
  const [savedSnapshot, setSavedSnapshot] = useState(() => ({
    classify: serializeModels(initialClassify),
    llm: serializeModels(initialLlm),
  }))

  const isDirty =
    serializeModels(classifyModels) !== savedSnapshot.classify ||
    serializeModels(llmModels) !== savedSnapshot.llm

  const configuredSources = useMemo(
    () =>
      buildConfiguredAiSources(configuredProviders, (provider) =>
        tFields(getAiProviderLabelKey(provider) as never),
      ),
    [configuredProviders, tFields],
  )

  const save = useMutation(
    orpc.aiProvidersAPIs.updateWorkspaceAiDefaultsAPI.mutationOptions({
      onSuccess: async () => {
        setSavedSnapshot({
          classify: serializeModels(classifyModels),
          llm: serializeModels(llmModels),
        })
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.getWorkspaceAiDefaultsAPI.key(),
        })
        toast.success(t("defaults.saved"))
      },
      onError: () => toast.error(t("defaults.saveFailed")),
    }),
  )

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-col gap-0.5 border-border border-b px-5 py-4">
        <h2 className="font-semibold text-sm">{t("defaults.title")}</h2>
        <p className="text-muted-foreground text-xs">
          {t("defaults.description")}
        </p>
      </div>

      <div className="divide-y divide-border">
        <div className="grid gap-3 px-5 py-5 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)] md:items-start md:gap-6">
          <div className="flex flex-col gap-1">
            <span className="font-medium text-sm">
              {t("defaults.classify")}
            </span>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {t("defaults.classifyShort")}
            </p>
          </div>
          <MultiModelAutocomplete
            configuredSources={configuredSources}
            description={t("defaults.classifyDescription")}
            disabled={save.isPending}
            hideLabel
            initialModels={initialModels}
            label={t("defaults.classify")}
            onChange={setClassifyModels}
            roleFilter="classify"
            value={classifyModels}
            workspaceId={workspaceId}
          />
        </div>

        <div className="grid gap-3 px-5 py-5 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)] md:items-start md:gap-6">
          <div className="flex flex-col gap-1">
            <span className="font-medium text-sm">{t("defaults.llm")}</span>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {t("defaults.llmShort")}
            </p>
          </div>
          <MultiModelAutocomplete
            configuredSources={configuredSources}
            description={t("defaults.llmDescription")}
            disabled={save.isPending}
            hideLabel
            initialModels={initialModels}
            label={t("defaults.llm")}
            onChange={setLlmModels}
            roleFilter="llm"
            value={llmModels}
            workspaceId={workspaceId}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-border border-t bg-muted/30 px-5 py-3">
        <p className="text-muted-foreground text-xs">
          {isDirty ? t("defaults.unsavedChanges") : t("defaults.fallbackNote")}
        </p>
        <Button
          disabled={!isDirty || save.isPending}
          onClick={() =>
            save.mutate({
              workspaceId,
              classifyModels,
              llmModels,
            })
          }
          size="sm"
          type="button"
        >
          {save.isPending ? (
            <Loader2Icon className="animate-spin" data-icon="inline-start" />
          ) : null}
          {tFields("actions.save")}
        </Button>
      </div>
    </section>
  )
}
