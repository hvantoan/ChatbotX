"use client"

import type { AIAgentProvider } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Input } from "@inboxos.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@inboxos.io/ui/components/ui/select"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"

/** What the picker asks the server to list models for. */
export type ModelPickerSource =
  | { provider: AIAgentProvider; integrationId?: undefined }
  | { integrationId: string; provider?: undefined }

/**
 * One model id input backed by the provider's live model list.
 *
 * "Check" asks the server to call the provider's `/models` endpoint; the
 * answer fills a dropdown that writes into the input. It never blocks typing:
 * a provider that lists nothing, rejects the key or cannot be reached shows a
 * message and leaves the input usable, which is the documented fallback for
 * providers without a listing endpoint.
 */
export function ModelPicker({
  workspaceId,
  source,
  value,
  onChange,
  disabled,
  id,
}: {
  workspaceId: string
  source: ModelPickerSource
  value: string
  onChange: (model: string) => void
  disabled?: boolean
  id?: string
}) {
  const t = useTranslations("aiProviders")
  const tFields = useTranslations()
  const [requested, setRequested] = useState(false)

  const modelsQuery = useQuery({
    ...orpc.aiProvidersAPIs.listAiProviderModelsAPI.queryOptions({
      input: source.integrationId
        ? { workspaceId, integrationId: source.integrationId }
        : { workspaceId, provider: source.provider },
    }),
    enabled: requested && !disabled,
    retry: false,
    staleTime: 60_000,
  })

  const models = modelsQuery.data?.models ?? []
  const hasCurrentInList = models.some((model) => model.id === value)

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          aria-label={tFields("fields.model.label")}
          disabled={disabled}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t("models.placeholder")}
          value={value}
        />
        {models.length > 0 ? (
          <Select
            disabled={disabled}
            onValueChange={(next) => onChange(next as string)}
            value={hasCurrentInList ? value : undefined}
          >
            <SelectTrigger aria-label={t("models.pick")} className="w-44">
              <SelectValue placeholder={t("models.pick")} />
            </SelectTrigger>
            <SelectContent>
              {models.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.label ?? model.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Button
          aria-label={t("models.check")}
          disabled={disabled || modelsQuery.isFetching}
          onClick={() => setRequested(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          {modelsQuery.isFetching ? (
            <Loader2Icon className="animate-spin" data-icon="inline-start" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" />
          )}
          {models.length > 0 ? t("models.refresh") : t("models.check")}
        </Button>
      </div>
      {modelsQuery.isError ? (
        <p className="text-destructive text-xs">{t("models.unavailable")}</p>
      ) : null}
      {models.length === 0 && modelsQuery.isSuccess ? (
        <p className="text-muted-foreground text-xs">{t("models.none")}</p>
      ) : null}
    </div>
  )
}
