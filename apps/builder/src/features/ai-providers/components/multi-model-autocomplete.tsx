"use client"

import type { AiProviderHealthEntry } from "@inboxos.io/business"
import type {
  AIAgentProvider,
  AIAgentProviderModels,
  WorkspaceAiModelCapabilities,
} from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Input } from "@inboxos.io/ui/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inboxos.io/ui/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  InfoIcon,
  Loader2Icon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import { orpc } from "@/lib/orpc/query"

export type ConfiguredAiSource = {
  id: string
  provider?: AIAgentProvider
  integrationId?: string
  label: string
}

type ModelOption = {
  key: string
  sourceId: string
  sourceLabel: string
  provider?: AIAgentProvider
  integrationId?: string
  model: string
  label: string
  capabilities: WorkspaceAiModelCapabilities
}

const EMBEDDING_ID_RE =
  /(?:^|[/_:-])(?:text-)?embedding|embed(?:der)?|bge-|e5-|gte-/i
const CLASSIFY_ID_RE =
  /decision[-_]?model|system[-_]?one|(?:^|[/_:-])jev[-_]?\d/i

type PublicWorkspaceAiModel = Omit<WorkspaceAiModelModel, "workspaceId">

function resolveModelRole(
  row: PublicWorkspaceAiModel,
): "classify" | "llm" | "embedding" | "both" {
  const explicit = row.capabilities?.role
  if (explicit) {
    return explicit
  }
  if (EMBEDDING_ID_RE.test(row.modelId)) {
    return "embedding"
  }
  if (CLASSIFY_ID_RE.test(row.modelId)) {
    return "classify"
  }
  return "both"
}

const entryKey = (entry: AIAgentProviderModels[number]): string =>
  "kind" in entry
    ? `openaiCompatible:${entry.integrationId}:${entry.model}`
    : `provider:${entry.provider}:${entry.model}`

/**
 * Chuyển danh sách sức khỏe provider đã cấu hình thành nguồn cho bộ chọn model.
 */
export function buildConfiguredAiSources(
  entries: readonly AiProviderHealthEntry[],
  formatProviderLabel: (provider: AIAgentProvider) => string,
): ConfiguredAiSource[] {
  const seen = new Set<string>()
  const sources: ConfiguredAiSource[] = []

  for (const entry of entries) {
    if (entry.provider === "openaiCompatible") {
      if (!entry.integrationId) {
        continue
      }
      const id = `openaiCompatible:${entry.integrationId}`
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      sources.push({
        id,
        integrationId: entry.integrationId,
        label: entry.name ?? "OpenAI Compatible",
      })
      continue
    }

    const id = `provider:${entry.provider}`
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    sources.push({
      id,
      provider: entry.provider,
      label: entry.name ?? formatProviderLabel(entry.provider),
    })
  }

  return sources
}

/**
 * Bộ chọn multi-select model hợp nhất đọc tức thì từ danh mục `WorkspaceAiModel`
 * đã lưu trữ, kèm badge năng lực và bộ lọc theo provider ngay trong popover.
 */
export function MultiModelAutocomplete({
  workspaceId,
  label,
  description,
  hint,
  hideLabel = false,
  configuredSources,
  initialModels,
  roleFilter,
  enableQuery = true,
  value,
  onChange,
  disabled,
}: {
  workspaceId: string
  label: string
  description: string
  hint?: string
  hideLabel?: boolean
  configuredSources: ConfiguredAiSource[]
  initialModels?: PublicWorkspaceAiModel[]
  roleFilter?: "classify" | "llm"
  enableQuery?: boolean
  value: AIAgentProviderModels
  onChange: (next: AIAgentProviderModels) => void
  disabled?: boolean
}) {
  const t = useTranslations("settings.aiMultiModel")
  const tRoot = useTranslations()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [providerFilter, setProviderFilter] = useState<string>("all")

  const modelsQuery = useQuery({
    ...orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.queryOptions({
      input: { workspaceId, enabledOnly: true },
    }),
    initialData: initialModels ? { models: initialModels } : undefined,
    enabled: !disabled && enableQuery,
    retry: false,
    staleTime: 60_000,
  })

  const allOptions = useMemo<ModelOption[]>(() => {
    const rows = (modelsQuery.data?.models ?? []).filter((row) => {
      if (!row.enabled) {
        return false
      }
      const role = resolveModelRole(row)
      if (role === "embedding") {
        return false
      }
      if (!roleFilter) {
        return true
      }
      return role === "both" || role === roleFilter
    })
    return rows.map((row) => {
      const effectiveRole = resolveModelRole(row)
      const sourceId =
        row.provider === "openaiCompatible"
          ? `openaiCompatible:${row.integrationId ?? ""}`
          : `provider:${row.provider}`
      const source = configuredSources.find((item) => item.id === sourceId)
      const sourceLabel =
        source?.label ??
        (row.provider === "openaiCompatible"
          ? "OpenAI Compatible"
          : tRoot(getAiProviderLabelKey(row.provider) as never))

      return {
        key:
          row.provider === "openaiCompatible"
            ? `openaiCompatible:${row.integrationId ?? ""}:${row.modelId}`
            : `provider:${row.provider}:${row.modelId}`,
        sourceId,
        sourceLabel,
        provider:
          row.provider === "openaiCompatible"
            ? undefined
            : (row.provider as AIAgentProvider),
        integrationId: row.integrationId ?? undefined,
        model: row.modelId,
        label: row.label,
        capabilities: {
          ...(row.capabilities ?? {}),
          ...(effectiveRole === "both" ? {} : { role: effectiveRole }),
        },
      }
    })
  }, [configuredSources, modelsQuery.data?.models, roleFilter, tRoot])

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase()
    return allOptions.filter((option) => {
      if (providerFilter !== "all" && option.sourceId !== providerFilter) {
        return false
      }
      if (!q) {
        return true
      }
      return (
        option.label.toLowerCase().includes(q) ||
        option.model.toLowerCase().includes(q) ||
        option.sourceLabel.toLowerCase().includes(q)
      )
    })
  }, [allOptions, providerFilter, search])

  const selectedKeys = useMemo(
    () => new Set(value.map((entry) => entryKey(entry))),
    [value],
  )

  const toggleOption = (option: ModelOption) => {
    if (selectedKeys.has(option.key)) {
      onChange(value.filter((entry) => entryKey(entry) !== option.key))
      return
    }
    const nextEntry: AIAgentProviderModels[number] = option.integrationId
      ? {
          kind: "openaiCompatible",
          integrationId: option.integrationId,
          model: option.model,
        }
      : {
          provider: option.provider as AIAgentProvider,
          model: option.model,
        }
    onChange([...value, nextEntry])
  }

  const moveSelected = (index: number, offset: -1 | 1) => {
    const target = index + offset
    if (target < 0 || target >= value.length) {
      return
    }
    const next = [...value]
    const [item] = next.splice(index, 1)
    if (item) {
      next.splice(target, 0, item)
    }
    onChange(next)
  }

  const labelForEntry = (entry: AIAgentProviderModels[number]): string => {
    if ("kind" in entry) {
      const source = configuredSources.find(
        (item) => item.integrationId === entry.integrationId,
      )
      return source?.label ?? "OpenAI Compatible"
    }
    const source = configuredSources.find(
      (item) => item.provider === entry.provider,
    )
    if (source) {
      return source.label
    }
    return tRoot(getAiProviderLabelKey(entry.provider) as never)
  }

  const labelRow = (
    <div className="flex items-center gap-1.5">
      <div className="font-medium text-sm">{label}</div>
      {description ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label={description}
                className="text-muted-foreground hover:text-foreground"
                type="button"
              />
            }
          >
            <InfoIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">{description}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )

  if (configuredSources.length === 0) {
    return (
      <div className="flex flex-col gap-1.5">
        {hideLabel ? null : labelRow}
        <div className="rounded-lg border border-border border-dashed bg-muted/30 px-3 py-2.5 text-muted-foreground text-xs">
          {t("noConfiguredProviders")}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {hideLabel ? null : labelRow}

      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <Button
              className="h-auto min-h-10 w-full justify-between px-3 py-2 text-left font-normal"
              type="button"
              variant="outline"
            />
          }
        >
          <span className="truncate text-muted-foreground text-xs">
            {value.length > 0 ? `${value.length} model` : t("selectModels")}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {modelsQuery.isFetching ? (
              <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" />
            ) : null}
            <ChevronsUpDownIcon className="size-4 text-muted-foreground" />
          </span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-(--anchor-width) min-w-(--anchor-width) p-0"
          sideOffset={6}
        >
          <div className="flex flex-col gap-2 border-border border-b p-2.5">
            <div className="relative">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 pl-8 text-xs"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("searchPlaceholder")}
                value={search}
              />
            </div>
            {configuredSources.length > 1 ? (
              <div className="flex flex-wrap gap-1">
                <button
                  className={cn(
                    "rounded-md px-2 py-1 font-medium text-xs transition-colors",
                    providerFilter === "all"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setProviderFilter("all")}
                  type="button"
                >
                  {t("allProviders")}
                </button>
                {configuredSources.map((source) => (
                  <button
                    className={cn(
                      "rounded-md px-2 py-1 font-medium text-xs transition-colors",
                      providerFilter === source.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground",
                    )}
                    key={source.id}
                    onClick={() => setProviderFilter(source.id)}
                    type="button"
                  >
                    {source.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="max-h-64 overflow-y-auto p-1.5">
            {(() => {
              if (modelsQuery.isLoading && filteredOptions.length === 0) {
                return (
                  <div className="flex items-center justify-center gap-2 py-6 text-muted-foreground text-xs">
                    <Loader2Icon className="size-3.5 animate-spin" />
                    {t("loadingModels")}
                  </div>
                )
              }
              if (allOptions.length === 0) {
                return (
                  <div className="px-3 py-6 text-center text-muted-foreground text-xs">
                    {t("noImportedModelsHint")}
                  </div>
                )
              }
              if (filteredOptions.length === 0) {
                return (
                  <div className="py-6 text-center text-muted-foreground text-xs">
                    {t("noMatchingModels")}
                  </div>
                )
              }
              return filteredOptions.map((option) => {
                const isSelected = selectedKeys.has(option.key)
                return (
                  <button
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted",
                      isSelected && "bg-primary/10 text-primary",
                    )}
                    key={option.key}
                    onClick={() => toggleOption(option)}
                    type="button"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium">
                          {option.label}
                        </span>
                        {option.capabilities.role === "classify" ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            Classify
                          </Badge>
                        ) : null}
                        {option.capabilities.role === "llm" ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            LLM
                          </Badge>
                        ) : null}
                        {option.capabilities.contextWindow ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            {String(option.capabilities.contextWindow)}
                          </Badge>
                        ) : null}
                        {option.capabilities.supportsVision ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            Vision
                          </Badge>
                        ) : null}
                        {option.capabilities.supportsTools ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            Tools
                          </Badge>
                        ) : null}
                        {option.capabilities.supportsJsonMode ? (
                          <Badge
                            className="px-1.5 py-0 text-[10px]"
                            variant="secondary"
                          >
                            JSON
                          </Badge>
                        ) : null}
                      </div>
                      <span className="truncate font-mono text-muted-foreground">
                        {option.sourceLabel} · {option.model}
                      </span>
                    </div>
                    {isSelected ? (
                      <CheckIcon className="size-4 shrink-0 text-primary" />
                    ) : null}
                  </button>
                )
              })
            })()}
          </div>
        </PopoverContent>
      </Popover>

      {value.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <ol className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
            {value.map((entry, index) => {
              const key = entryKey(entry)
              const isPrimary = index === 0
              return (
                <li
                  className="flex items-center justify-between gap-2.5 px-3 py-2 text-xs"
                  key={key}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span
                      className={cn(
                        "inline-flex size-5 shrink-0 items-center justify-center rounded-md font-semibold text-[11px] tabular-nums",
                        isPrimary
                          ? "bg-primary/10 text-primary"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {index + 1}
                    </span>
                    <div className="flex min-w-0 items-center gap-1.5 truncate">
                      <span className="shrink-0 font-medium text-foreground">
                        {labelForEntry(entry)}
                      </span>
                      <span className="text-muted-foreground">·</span>
                      <span className="truncate font-mono text-muted-foreground">
                        {entry.model}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {value.length > 1 ? (
                      <>
                        <button
                          aria-label={t("moveUp")}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                          disabled={disabled || index === 0}
                          onClick={() => moveSelected(index, -1)}
                          type="button"
                        >
                          <ArrowUpIcon className="size-3.5" />
                        </button>
                        <button
                          aria-label={t("moveDown")}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                          disabled={disabled || index === value.length - 1}
                          onClick={() => moveSelected(index, 1)}
                          type="button"
                        >
                          <ArrowDownIcon className="size-3.5" />
                        </button>
                      </>
                    ) : null}
                    <button
                      aria-label={t("remove")}
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                      disabled={disabled}
                      onClick={() =>
                        onChange(value.filter((_, i) => i !== index))
                      }
                      type="button"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ol>
          <p className="text-muted-foreground text-xs">
            {t("selectedOrderHint")}
          </p>
        </div>
      ) : null}

      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  )
}
