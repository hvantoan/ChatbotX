"use client"

import { aiChatProviders } from "@inboxos.io/ai"
import type {
  AIAgentProvider,
  AIAgentProviderModels,
} from "@inboxos.io/database/partials"
import { Autocomplete } from "@inboxos.io/ui/components/form/autocomplete"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  InfoIcon,
  PlusIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { getOpenaiCompatibleIntegrationLabel } from "@/features/integration-openai-compatible/model-options"
import type { IntegrationOpenaiCompatibleResource } from "@/features/integration-openai-compatible/schema/resource"
import { ModelPicker, type ModelPickerSource } from "./model-picker"

/** A provider entry a row can point at: a built-in provider or a connected integration. */
export type ModelFallbackSource = ModelPickerSource

export type ModelFallbackRow = {
  /** Stable client-side identity; never persisted. */
  key: string
  source: ModelFallbackSource
  model: string
}

export const modelFallbackRowKey = (): string =>
  `row-${Math.random().toString(36).slice(2, 10)}`

/** Stored `AIAgentProviderModels` → editable rows, in stored order. */
export const toModelFallbackRows = (models: unknown[]): ModelFallbackRow[] =>
  (models as AIAgentProviderModels).map((entry) =>
    "kind" in entry
      ? {
          key: modelFallbackRowKey(),
          source: { integrationId: entry.integrationId },
          model: entry.model,
        }
      : {
          key: modelFallbackRowKey(),
          source: { provider: entry.provider },
          model: entry.model,
        },
  )

/** Editable rows → the stored shape, dropping rows with no model id. */
export const toModelFallbackEntries = (
  rows: ModelFallbackRow[],
): AIAgentProviderModels =>
  rows
    .filter((row) => row.model.trim().length > 0)
    .map((row) =>
      row.source.integrationId
        ? {
            kind: "openaiCompatible" as const,
            integrationId: row.source.integrationId,
            model: row.model.trim(),
          }
        : {
            // SAFETY: a row's source is either an integration id or one of the
            // provider strings offered by the selector, all of which come from
            // `aiChatProviders` (typed as `AIAgentProvider`).
            provider: row.source.provider as AIAgentProvider,
            model: row.model.trim(),
          },
    ) as AIAgentProviderModels

/**
 * An ordered fallback list editor: each row is a provider (or OpenAI-compatible
 * connection) plus a model id, tried top to bottom. Shared by the workspace
 * defaults (Settings → AI Providers) and the Master Agent's own overrides, so
 * the two behave identically.
 */
export function ModelFallbackListField({
  workspaceId,
  label,
  description,
  hint,
  rows,
  onChange,
  integrations,
  disabled,
}: {
  workspaceId: string
  label: string
  description: string
  /** Rendered under the list, e.g. "empty = use the workspace default". */
  hint?: string
  rows: ModelFallbackRow[]
  onChange: (rows: ModelFallbackRow[]) => void
  integrations: IntegrationOpenaiCompatibleResource[]
  disabled?: boolean
}) {
  const t = useTranslations("aiProviders")
  const tFields = useTranslations()

  const sourceLabel = (source: ModelFallbackSource): string => {
    if (source.integrationId) {
      const integration = integrations.find(
        (item) => item.id === source.integrationId,
      )
      return integration
        ? getOpenaiCompatibleIntegrationLabel(integration)
        : t("models.openaiCompatibleFallback")
    }
    return tFields(getAiProviderLabelKey(source.provider as never) as never)
  }

  const updateRow = (key: string, patch: Partial<ModelFallbackRow>) => {
    onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const move = (index: number, offset: -1 | 1) => {
    const target = index + offset
    if (target < 0 || target >= rows.length) {
      return
    }
    const next = [...rows]
    const [row] = next.splice(index, 1)
    if (row) {
      next.splice(target, 0, row)
    }
    onChange(next)
  }

  const defaultSource = (): ModelFallbackSource => {
    const firstProvider = aiChatProviders[0]
    if (firstProvider) {
      return { provider: firstProvider.provider }
    }
    const firstIntegration = integrations[0]
    return firstIntegration
      ? { integrationId: firstIntegration.id }
      : { provider: "openai" }
  }

  const defaultModelFor = (source: ModelFallbackSource): string => {
    if (source.integrationId) {
      return (
        integrations.find((item) => item.id === source.integrationId)
          ?.defaultModel ?? ""
      )
    }
    return (
      aiChatProviders.find((item) => item.provider === source.provider)
        ?.defaultModel ?? ""
    )
  }

  const addRow = () => {
    const source = defaultSource()
    onChange([
      ...rows,
      {
        key: modelFallbackRowKey(),
        source,
        model: defaultModelFor(source),
      },
    ])
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="font-medium text-sm">{label}</div>
      <p className="text-muted-foreground text-xs">{description}</p>

      <div className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <div className="flex items-center gap-2" key={row.key}>
            <Autocomplete
              ariaLabel={tFields("fields.provider.label")}
              className="w-48 shrink-0"
              disabled={disabled}
              emptyText={tFields("actions.noRecordFound")}
              onValueChange={(next) => {
                const [kind, value] = next.split(":", 2)
                // SAFETY: the option values are built from `aiChatProviders`
                // (typed `AIAgentProvider`) and this workspace's integrations,
                // so the parsed segment is one of those two shapes.
                const source: ModelFallbackSource =
                  kind === "openaiCompatible"
                    ? { integrationId: value ?? "" }
                    : { provider: (value ?? "") as AIAgentProvider }
                updateRow(row.key, {
                  source,
                  model: defaultModelFor(source),
                })
              }}
              options={[
                ...aiChatProviders.map((provider) => ({
                  label: tFields(
                    getAiProviderLabelKey(provider.provider) as never,
                  ),
                  value: `provider:${provider.provider}`,
                })),
                ...integrations.map((integration) => ({
                  label: getOpenaiCompatibleIntegrationLabel(integration),
                  value: `openaiCompatible:${integration.id}`,
                })),
              ]}
              placeholder={tFields("actions.pleaseSelect")}
              searchPlaceholder={tFields("actions.search")}
              value={
                row.source.integrationId
                  ? `openaiCompatible:${row.source.integrationId}`
                  : `provider:${row.source.provider}`
              }
            />
            <ModelPicker
              disabled={disabled}
              onChange={(model) => updateRow(row.key, { model })}
              source={row.source}
              value={row.model}
              workspaceId={workspaceId}
            />
            <Button
              aria-label={t("models.moveUp", { name: sourceLabel(row.source) })}
              disabled={disabled || index === 0}
              onClick={() => move(index, -1)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ArrowUpIcon />
            </Button>
            <Button
              aria-label={t("models.moveDown", {
                name: sourceLabel(row.source),
              })}
              disabled={disabled || index === rows.length - 1}
              onClick={() => move(index, 1)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ArrowDownIcon />
            </Button>
            <Button
              aria-label={t("models.remove", { name: sourceLabel(row.source) })}
              disabled={disabled}
              onClick={() =>
                onChange(rows.filter((candidate) => candidate.key !== row.key))
              }
              size="icon"
              type="button"
              variant="ghost"
            >
              <XIcon />
            </Button>
          </div>
        ))}
      </div>

      {rows.length === 1 ? (
        <p className="flex items-start gap-1 text-muted-foreground text-xs">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("models.singleModelHint")}</span>
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <Button
          disabled={disabled}
          onClick={addRow}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlusIcon data-icon="inline-start" />
          {tFields("actions.add")}
        </Button>
        {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
      </div>
    </div>
  )
}
