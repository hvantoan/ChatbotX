"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { IntegrationOpenaiCompatibleResource } from "@/features/integration-openai-compatible/schema/resource"
import { orpc } from "@/lib/orpc/query"
import {
  ModelFallbackListField,
  type ModelFallbackRow,
  toModelFallbackEntries,
  toModelFallbackRows,
} from "./model-fallback-list-field"

export type WorkspaceAiDefaultsData = {
  classifyModels: unknown[]
  llmModels: unknown[]
}

/**
 * The workspace's two default model lists. Everything that runs a model and has
 * no list of its own resolves through these (`resolveModelList`), so an empty
 * list means "this feature must be configured on its own".
 */
export function AiDefaultsForm({
  workspaceId,
  initialDefaults,
  integrations,
}: {
  workspaceId: string
  initialDefaults: WorkspaceAiDefaultsData
  integrations: IntegrationOpenaiCompatibleResource[]
}) {
  const t = useTranslations("aiProviders")
  const tFields = useTranslations()
  const queryClient = useQueryClient()
  const [classifyRows, setClassifyRows] = useState<ModelFallbackRow[]>(() =>
    toModelFallbackRows(initialDefaults.classifyModels),
  )
  const [llmRows, setLlmRows] = useState<ModelFallbackRow[]>(() =>
    toModelFallbackRows(initialDefaults.llmModels),
  )

  const save = useMutation(
    orpc.aiProvidersAPIs.updateWorkspaceAiDefaultsAPI.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.getWorkspaceAiDefaultsAPI.key(),
        })
        toast.success(t("defaults.saved"))
      },
      onError: () => toast.error(t("defaults.saveFailed")),
    }),
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <ModelFallbackListField
        description={t("defaults.classifyDescription")}
        disabled={save.isPending}
        integrations={integrations}
        label={t("defaults.classify")}
        onChange={setClassifyRows}
        rows={classifyRows}
        workspaceId={workspaceId}
      />
      <ModelFallbackListField
        description={t("defaults.llmDescription")}
        disabled={save.isPending}
        integrations={integrations}
        label={t("defaults.llm")}
        onChange={setLlmRows}
        rows={llmRows}
        workspaceId={workspaceId}
      />

      <Button
        className="self-end"
        disabled={save.isPending}
        onClick={() =>
          save.mutate({
            workspaceId,
            classifyModels: toModelFallbackEntries(classifyRows),
            llmModels: toModelFallbackEntries(llmRows),
          })
        }
        type="button"
      >
        {save.isPending ? (
          <Loader2Icon className="animate-spin" data-icon="inline-start" />
        ) : null}
        {tFields("actions.save")}
      </Button>
    </div>
  )
}
