"use client"

import type { AiProviderHealthEntry } from "@inboxos.io/business"
import type { AIAgentProviderModels } from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Label } from "@inboxos.io/ui/components/ui/label"
import { Switch } from "@inboxos.io/ui/components/ui/switch"
import { Textarea } from "@inboxos.io/ui/components/ui/textarea"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import {
  buildConfiguredAiSources,
  MultiModelAutocomplete,
} from "@/features/ai-providers/components/multi-model-autocomplete"
import { orpc } from "@/lib/orpc/query"

export type MasterAgentConfigFormData = {
  configured: boolean
  enabled: boolean
  autoApproveDiff: boolean
  prompt: string | null
  llmModels: unknown[]
  classifyModels: unknown[]
  effectiveLlmModels: unknown[]
  effectiveClassifyModels: unknown[]
}

const describeModels = (models: unknown[]): string =>
  models
    .map((entry) => {
      const record = entry as { model?: unknown; provider?: unknown }
      return typeof record.model === "string"
        ? `${String(record.provider ?? "openai-compatible")}/${record.model}`
        : ""
    })
    .filter((label) => label.length > 0)
    .join(", ")

/**
 * Settings → Master Agent: the workspace-wide switches, the extra prompt lines,
 * and the agent's OWN model lists. An empty list inherits the workspace default
 * — shown read-only underneath, so nobody wonders which model actually runs.
 */
export function MasterAgentConfigForm({
  workspaceId,
  initialConfig,
  configuredProviders = [],
  initialModels,
  canManageAiProviders = true,
}: {
  workspaceId: string
  initialConfig: MasterAgentConfigFormData
  configuredProviders?: readonly AiProviderHealthEntry[]
  initialModels?: WorkspaceAiModelModel[]
  canManageAiProviders?: boolean
}) {
  const t = useTranslations("masterAgent")
  const tFields = useTranslations()
  const queryClient = useQueryClient()
  const [enabled, setEnabled] = useState(initialConfig.enabled)
  const [autoApproveDiff, setAutoApproveDiff] = useState(
    initialConfig.autoApproveDiff,
  )
  const [prompt, setPrompt] = useState(initialConfig.prompt ?? "")
  const [llmModels, setLlmModels] = useState<AIAgentProviderModels>(
    () => (initialConfig.llmModels as AIAgentProviderModels) ?? [],
  )
  const [classifyModels, setClassifyModels] = useState<AIAgentProviderModels>(
    () => (initialConfig.classifyModels as AIAgentProviderModels) ?? [],
  )

  const configuredSources = useMemo(
    () =>
      buildConfiguredAiSources(configuredProviders, (provider) =>
        tFields(getAiProviderLabelKey(provider) as never),
      ),
    [configuredProviders, tFields],
  )

  const save = useMutation(
    orpc.masterAgentAPIs.updateMasterAgentConfigAPI.mutationOptions({
      onSuccess: async (view) => {
        setEnabled(view.enabled)
        setAutoApproveDiff(view.autoApproveDiff)
        setPrompt(view.prompt ?? "")
        setLlmModels((view.llmModels as AIAgentProviderModels) ?? [])
        setClassifyModels((view.classifyModels as AIAgentProviderModels) ?? [])
        await queryClient.invalidateQueries({
          queryKey: orpc.masterAgentAPIs.getMasterAgentConfigAPI.key(),
        })
        toast.success(t("config.saved"))
      },
      onError: () => toast.error(t("errors.saveConfigFailed")),
    }),
  )

  const effectiveLlm = describeModels(initialConfig.effectiveLlmModels)
  const effectiveClassify = describeModels(
    initialConfig.effectiveClassifyModels,
  )

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {initialConfig.configured ? null : (
        <p className="text-muted-foreground text-sm">
          {t("config.notConfigured")}
        </p>
      )}

      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="master-agent-enabled">{t("config.enabled")}</Label>
        <Switch
          checked={enabled}
          id="master-agent-enabled"
          onCheckedChange={setEnabled}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="master-agent-auto-approve">
            {t("config.autoApproveDiff")}
          </Label>
          <Switch
            checked={autoApproveDiff}
            id="master-agent-auto-approve"
            onCheckedChange={setAutoApproveDiff}
          />
        </div>
        <p className="text-muted-foreground text-xs">
          {t("config.autoApproveDiffHint")}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="master-agent-prompt">{t("config.prompt")}</Label>
        <Textarea
          id="master-agent-prompt"
          onChange={(event) => setPrompt(event.target.value)}
          rows={4}
          value={prompt}
        />
        <p className="text-muted-foreground text-xs">
          {t("config.promptHint")}
        </p>
      </div>

      <MultiModelAutocomplete
        configuredSources={configuredSources}
        description={t("config.classifyDescription")}
        disabled={save.isPending}
        enableQuery={canManageAiProviders}
        hint={
          classifyModels.length === 0 && effectiveClassify
            ? t("config.inherited", { models: effectiveClassify })
            : undefined
        }
        initialModels={initialModels}
        label={t("config.classifyModels")}
        onChange={setClassifyModels}
        roleFilter="classify"
        value={classifyModels}
        workspaceId={workspaceId}
      />

      <MultiModelAutocomplete
        configuredSources={configuredSources}
        description={t("config.llmDescription")}
        disabled={save.isPending}
        enableQuery={canManageAiProviders}
        hint={
          llmModels.length === 0 && effectiveLlm
            ? t("config.inherited", { models: effectiveLlm })
            : undefined
        }
        initialModels={initialModels}
        label={t("config.llmModels")}
        onChange={setLlmModels}
        roleFilter="llm"
        value={llmModels}
        workspaceId={workspaceId}
      />

      <Button
        className="self-end"
        disabled={save.isPending}
        onClick={() =>
          save.mutate({
            workspaceId,
            enabled,
            autoApproveDiff,
            prompt: prompt.trim() ? prompt.trim() : null,
            llmModels,
            classifyModels,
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
