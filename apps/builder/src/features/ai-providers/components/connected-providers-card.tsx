"use client"

import type {
  AiProviderConnectionTestStatus,
  AiProviderHealthEntry,
  AiProviderHealthOverview,
  AiProviderHealthState,
} from "@inboxos.io/business"
import type { WorkspaceAiModelProvider } from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Switch } from "@inboxos.io/ui/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { disconnectClaudeAction } from "@/features/integration-claude/actions/disconnect.action"
import { disconnectDeepSeekAction } from "@/features/integration-deepseek/actions/disconnect.action"
import { disconnectGeminiAction } from "@/features/integration-gemini/actions/disconnect.action"
import { disconnectMuseAction } from "@/features/integration-muse/actions/disconnect.action"
import { disconnectOpenAIAction } from "@/features/integration-openai/actions/disconnect.action"
import { disconnectOpenaiCompatibleAction } from "@/features/integration-openai-compatible/actions/disconnect.action"
import { disconnectOpenRouterAction } from "@/features/integration-openrouter/actions/disconnect.action"
import { orpc } from "@/lib/orpc/query"
import { testAiProviderConnectionAction } from "../actions/test-connection.action"
import { AddProviderModal } from "./add-provider-modal"
import {
  ImportModelsModal,
  type ImportTargetProvider,
} from "./import-models-modal"
import { ManualModelModal, type ManualModelTarget } from "./manual-model-modal"

const STATE_KEY: Record<AiProviderHealthState, string> = {
  healthy: "settings.aiProvidersV2.status.healthy",
  temporary: "settings.aiProvidersV2.status.temporary",
  invalidKey: "settings.aiProvidersV2.status.invalidKey",
}

const STATE_BADGE_CLASS: Record<AiProviderHealthState, string> = {
  healthy: "bg-success/10 text-success",
  temporary: "bg-warning/15 text-warning",
  invalidKey: "bg-destructive/10 text-destructive",
}

const STATE_DOT_CLASS: Record<AiProviderHealthState, string> = {
  healthy: "bg-success",
  temporary: "bg-warning",
  invalidKey: "bg-destructive",
}

const TEST_STATUS_KEY: Record<AiProviderConnectionTestStatus, string> = {
  ok: "aiProviders.health.test.ok",
  invalidKey: "aiProviders.health.test.invalidKey",
  unreachable: "aiProviders.health.test.unreachable",
  notConnected: "aiProviders.health.test.notConnected",
}

type PublicWorkspaceAiModel = Omit<WorkspaceAiModelModel, "workspaceId">

function modelGroupKey(
  provider: WorkspaceAiModelProvider,
  integrationId?: string | null,
) {
  return provider === "openaiCompatible"
    ? `openaiCompatible:${integrationId ?? ""}`
    : `provider:${provider}`
}

/**
 * Màn hình quản lý thống nhất cho Settings → AI Providers (Approach A):
 * header `+ Thêm provider`, danh sách provider đã kết nối với thao tác
 * `Tải & Import`, `+ Thủ công`, `Test`, `Xóa` và danh sách model đã lưu.
 */
export function ConnectedProvidersCard({
  workspaceId,
  overview,
  initialModels,
}: {
  workspaceId: string
  overview: AiProviderHealthOverview
  initialModels: PublicWorkspaceAiModel[]
}) {
  const t = useTranslations("settings.aiProvidersV2")
  const tRoot = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()

  const [addOpen, setAddOpen] = useState(false)
  const [importTarget, setImportTarget] = useState<ImportTargetProvider | null>(
    null,
  )
  const [manualTarget, setManualTarget] = useState<ManualModelTarget | null>(
    null,
  )
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const [testingKey, setTestingKey] = useState<string | null>(null)
  const [testingModelId, setTestingModelId] = useState<string | null>(null)
  const [disconnectingKey, setDisconnectingKey] = useState<string | null>(null)

  const { executeAsync: testConnectionAsync } = useAction(
    testAiProviderConnectionAction.bind(null, workspaceId),
  )

  const modelsQuery = useQuery({
    ...orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.queryOptions({
      input: { workspaceId },
    }),
    initialData: { models: initialModels },
    staleTime: 60_000,
  })

  const modelsByGroup = useMemo(() => {
    const map = new Map<string, PublicWorkspaceAiModel[]>()
    for (const model of modelsQuery.data?.models ?? []) {
      const key = modelGroupKey(model.provider, model.integrationId)
      const list = map.get(key) ?? []
      list.push(model)
      map.set(key, list)
    }
    return map
  }, [modelsQuery.data?.models])

  const toggleModelMutation = useMutation(
    orpc.aiProvidersAPIs.toggleWorkspaceAiModelAPI.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.key(),
        })
      },
      onError: () => {
        toast.error(t("modelToggleFailed"))
      },
    }),
  )

  const deleteModelMutation = useMutation(
    orpc.aiProvidersAPIs.deleteWorkspaceAiModelAPI.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.key(),
        })
        toast.success(t("modelDeleted"))
      },
      onError: () => {
        toast.error(t("modelDeleteFailed"))
      },
    }),
  )

  const testModelMutation = useMutation(
    orpc.aiProvidersAPIs.testWorkspaceAiModelAPI.mutationOptions({
      onMutate: ({ id }) => {
        setTestingModelId(id)
      },
      onSuccess: (result) => {
        if (result.status === "ok") {
          toast.success(
            result.dimensions
              ? t("modelTest.okEmbedding", {
                  latencyMs: result.latencyMs,
                  dimensions: result.dimensions,
                })
              : t("modelTest.ok", { latencyMs: result.latencyMs }),
          )
          return
        }
        const baseMessage = t(
          `modelTest.${result.status}` as Parameters<typeof t>[0],
        )
        toast.error(
          result.message ? `${baseMessage} (${result.message})` : baseMessage,
        )
      },
      onError: () => {
        toast.error(t("modelTest.unreachable"))
      },
      onSettled: () => {
        setTestingModelId(null)
      },
    }),
  )

  const labelOf = (entry: AiProviderHealthEntry) =>
    entry.name ??
    tRoot(`aiProviders.${entry.provider}` as Parameters<typeof tRoot>[0])

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  const handleTest = async (entry: AiProviderHealthEntry) => {
    setTestingKey(entry.providerKey)
    try {
      const result = await testConnectionAsync(
        entry.provider === "openaiCompatible"
          ? { integrationId: entry.integrationId as string }
          : { provider: entry.provider },
      )
      if (result?.data) {
        const message = tRoot(
          TEST_STATUS_KEY[result.data.status] as Parameters<typeof tRoot>[0],
        )
        if (result.data.status === "ok") {
          toast.success(message)
        } else {
          toast.error(message)
        }
        router.refresh()
        return
      }
      if (result?.serverError) {
        toast.error(result.serverError)
      }
    } finally {
      setTestingKey(null)
    }
  }

  const handleDisconnect = async (entry: AiProviderHealthEntry) => {
    setDisconnectingKey(entry.providerKey)
    try {
      const result = await dispatchDisconnectAction(workspaceId, entry)
      if (result?.serverError) {
        toast.error(result.serverError)
        return
      }
      await queryClient.invalidateQueries({
        queryKey: orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.key(),
      })
      toast.success(t("disconnected", { provider: labelOf(entry) }))
      router.refresh()
    } catch {
      toast.error(t("disconnectFailed"))
    } finally {
      setDisconnectingKey(null)
    }
  }

  const importGroupKey = importTarget
    ? modelGroupKey(importTarget.provider, importTarget.integrationId)
    : ""
  const existingModelIdsForImport = useMemo(() => {
    const models = modelsByGroup.get(importGroupKey) ?? []
    return new Set(models.map((item) => item.modelId))
  }, [importGroupKey, modelsByGroup])

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="font-semibold text-sm">{t("connectedHeading")}</h2>
          <p className="text-muted-foreground text-xs">
            {t("connectedDescription")}
          </p>
        </div>
        <Button onClick={() => setAddOpen(true)} size="sm" type="button">
          <PlusIcon data-icon="inline-start" />
          {t("addProvider")}
        </Button>
      </div>

      {overview.providers.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border border-dashed bg-card px-6 py-10 text-center">
          <p className="max-w-sm text-muted-foreground text-xs">
            {t("noConnectedProviders")}
          </p>
          <Button onClick={() => setAddOpen(true)} size="sm" type="button">
            <PlusIcon data-icon="inline-start" />
            {t("addProvider")}
          </Button>
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {overview.providers.map((entry) => {
            const groupKey = modelGroupKey(entry.provider, entry.integrationId)
            const models = modelsByGroup.get(groupKey) ?? []
            const isExpanded = expandedKeys.has(groupKey)
            const isTesting = testingKey === entry.providerKey
            const isDisconnecting = disconnectingKey === entry.providerKey
            const providerLabel = labelOf(entry)

            return (
              <div className="flex flex-col" key={entry.providerKey}>
                <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <button
                      aria-label={providerLabel}
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      onClick={() => toggleExpanded(groupKey)}
                      type="button"
                    >
                      {isExpanded ? (
                        <ChevronDownIcon className="size-4" />
                      ) : (
                        <ChevronRightIcon className="size-4" />
                      )}
                    </button>
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-sm">
                          {providerLabel}
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-medium text-xs",
                            STATE_BADGE_CLASS[entry.state],
                          )}
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 rounded-full",
                              STATE_DOT_CLASS[entry.state],
                            )}
                          />
                          {tRoot(
                            STATE_KEY[entry.state] as Parameters<
                              typeof tRoot
                            >[0],
                          )}
                        </span>
                        <Badge variant="secondary">
                          {t("modelCount", { count: models.length })}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            aria-label={t("loadAndImport")}
                            onClick={() =>
                              setImportTarget({
                                provider: entry.provider,
                                integrationId: entry.integrationId,
                                label: providerLabel,
                              })
                            }
                            size="icon"
                            type="button"
                            variant="outline"
                          />
                        }
                      >
                        <DownloadIcon className="size-4" />
                      </TooltipTrigger>
                      <TooltipContent>{t("loadAndImport")}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            aria-label={t("addManual")}
                            onClick={() =>
                              setManualTarget({
                                provider: entry.provider,
                                integrationId: entry.integrationId,
                                label: providerLabel,
                                editing: null,
                              })
                            }
                            size="icon"
                            type="button"
                            variant="outline"
                          />
                        }
                      >
                        <PlusIcon className="size-4" />
                      </TooltipTrigger>
                      <TooltipContent>{t("addManual")}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            aria-label={t("test")}
                            disabled={isTesting}
                            onClick={() => handleTest(entry)}
                            size="icon"
                            type="button"
                            variant="outline"
                          />
                        }
                      >
                        {isTesting ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : (
                          <ActivityIcon className="size-4" />
                        )}
                      </TooltipTrigger>
                      <TooltipContent>{t("test")}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            aria-label={tRoot("actions.delete")}
                            disabled={isDisconnecting}
                            onClick={() => handleDisconnect(entry)}
                            size="icon"
                            type="button"
                            variant="ghost"
                          />
                        }
                      >
                        {isDisconnecting ? (
                          <Loader2Icon className="size-4 animate-spin" />
                        ) : (
                          <Trash2Icon className="size-4 text-muted-foreground hover:text-destructive" />
                        )}
                      </TooltipTrigger>
                      <TooltipContent>{tRoot("actions.delete")}</TooltipContent>
                    </Tooltip>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="border-border border-t bg-muted/20 px-4 py-3">
                    {models.length === 0 ? (
                      <p className="text-muted-foreground text-xs">
                        {t("noModelsYet")}
                      </p>
                    ) : (
                      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                        {models.map((model) => (
                          <div
                            className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
                            key={model.id}
                          >
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium">
                                  {model.label}
                                </span>
                                {model.source === "custom" ? (
                                  <Badge variant="outline">{t("manual")}</Badge>
                                ) : null}
                                {model.capabilities.role === "embedding" ? (
                                  <Badge variant="secondary">
                                    {t("embedding")}
                                  </Badge>
                                ) : null}
                                {model.capabilities.contextWindow ? (
                                  <Badge variant="secondary">
                                    {String(model.capabilities.contextWindow)}
                                  </Badge>
                                ) : null}
                                {model.capabilities.supportsVision ? (
                                  <Badge variant="secondary">Vision</Badge>
                                ) : null}
                                {model.capabilities.supportsTools ? (
                                  <Badge variant="secondary">Tools</Badge>
                                ) : null}
                                {model.capabilities.supportsJsonMode ? (
                                  <Badge variant="secondary">JSON</Badge>
                                ) : null}
                              </div>
                              <span className="truncate font-mono text-muted-foreground">
                                {model.modelId}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <Button
                                disabled={testingModelId === model.id}
                                onClick={() =>
                                  testModelMutation.mutate({
                                    workspaceId,
                                    id: model.id,
                                  })
                                }
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {testingModelId === model.id ? (
                                  <Loader2Icon
                                    className="animate-spin"
                                    data-icon="inline-start"
                                  />
                                ) : null}
                                {t("testModel")}
                              </Button>
                              <Switch
                                checked={model.enabled}
                                onCheckedChange={(checked) =>
                                  toggleModelMutation.mutate({
                                    workspaceId,
                                    id: model.id,
                                    enabled: Boolean(checked),
                                  })
                                }
                              />
                              <Button
                                aria-label={tRoot("actions.edit")}
                                onClick={() =>
                                  setManualTarget({
                                    provider: entry.provider,
                                    integrationId: entry.integrationId,
                                    label: providerLabel,
                                    editing: model,
                                  })
                                }
                                size="icon"
                                type="button"
                                variant="ghost"
                              >
                                <PencilIcon className="size-3.5" />
                              </Button>
                              <Button
                                aria-label={tRoot("actions.delete")}
                                onClick={() =>
                                  deleteModelMutation.mutate({
                                    workspaceId,
                                    id: model.id,
                                  })
                                }
                                size="icon"
                                type="button"
                                variant="ghost"
                              >
                                <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      <AddProviderModal
        onOpenChange={setAddOpen}
        open={addOpen}
        workspaceId={workspaceId}
      />

      <ImportModelsModal
        existingModelIds={existingModelIdsForImport}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setImportTarget(null)
          }
        }}
        open={Boolean(importTarget)}
        target={importTarget}
        workspaceId={workspaceId}
      />

      <ManualModelModal
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setManualTarget(null)
          }
        }}
        open={Boolean(manualTarget)}
        target={manualTarget}
        workspaceId={workspaceId}
      />
    </section>
  )
}

async function dispatchDisconnectAction(
  workspaceId: string,
  entry: AiProviderHealthEntry,
) {
  switch (entry.provider) {
    case "openai":
      return await disconnectOpenAIAction(workspaceId)
    case "gemini":
      return await disconnectGeminiAction(workspaceId)
    case "claude":
      return await disconnectClaudeAction(workspaceId)
    case "deepseek":
      return await disconnectDeepSeekAction(workspaceId)
    case "openrouter":
      return await disconnectOpenRouterAction(workspaceId)
    case "muse":
      return await disconnectMuseAction(workspaceId)
    case "openaiCompatible":
      return await disconnectOpenaiCompatibleAction(
        workspaceId,
        entry.integrationId as string,
      )
    default: {
      const unreachable: never = entry.provider
      throw new Error(`Unsupported provider: ${String(unreachable)}`)
    }
  }
}
