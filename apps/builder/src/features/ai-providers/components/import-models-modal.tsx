"use client"

import type {
  AIAgentProvider,
  WorkspaceAiModelProvider,
} from "@inboxos.io/database/partials"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Checkbox } from "@inboxos.io/ui/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"

export type ImportTargetProvider = {
  provider: WorkspaceAiModelProvider
  integrationId?: string
  label: string
}

/**
 * Hộp thoại tải danh sách model trực tiếp từ endpoint `/models` của provider
 * và cho phép người dùng chọn nhiều model để import lưu trữ vào DB.
 */
export function ImportModelsModal({
  workspaceId,
  target,
  existingModelIds,
  open,
  onOpenChange,
}: {
  workspaceId: string
  target: ImportTargetProvider | null
  existingModelIds: Set<string>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("settings.aiProvidersV2.importModal")
  const tRoot = useTranslations()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState("")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const liveModelsQuery = useQuery({
    ...orpc.aiProvidersAPIs.listAiProviderModelsAPI.queryOptions({
      input: target?.integrationId
        ? { workspaceId, integrationId: target.integrationId }
        : {
            workspaceId,
            provider: (target?.provider ?? "openai") as AIAgentProvider,
          },
    }),
    enabled: open && Boolean(target),
    retry: false,
    staleTime: 60_000,
  })

  const liveModels = liveModelsQuery.data?.models ?? []

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) {
      return liveModels
    }
    return liveModels.filter(
      (model) =>
        model.id.toLowerCase().includes(q) ||
        (model.label ?? "").toLowerCase().includes(q),
    )
  }, [liveModels, search])

  const importMutation = useMutation(
    orpc.aiProvidersAPIs.importWorkspaceAiModelsAPI.mutationOptions({
      onSuccess: async (data) => {
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.key(),
        })
        toast.success(t("importedSuccess", { count: data.models.length }))
        setSelectedIds(new Set())
        setSearch("")
        onOpenChange(false)
      },
      onError: () => {
        toast.error(t("importFailed"))
      },
    }),
  )

  const toggleModel = (modelId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(modelId)) {
        next.delete(modelId)
      } else {
        next.add(modelId)
      }
      return next
    })
  }

  const allFilteredSelected =
    filteredModels.length > 0 &&
    filteredModels.every((model) => selectedIds.has(model.id))

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allFilteredSelected) {
        for (const model of filteredModels) {
          next.delete(model.id)
        }
      } else {
        for (const model of filteredModels) {
          next.add(model.id)
        }
      }
      return next
    })
  }

  const handleImport = () => {
    if (!target || selectedIds.size === 0) {
      return
    }
    const chosen = liveModels
      .filter((model) => selectedIds.has(model.id))
      .map((model) => ({
        modelId: model.id,
        label: model.label ?? model.id,
        capabilities: model.capabilities,
      }))

    importMutation.mutate({
      workspaceId,
      provider: target.provider,
      integrationId: target.integrationId,
      models: chosen,
    })
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setSearch("")
      setSelectedIds(new Set())
    }
    onOpenChange(nextOpen)
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t("title", { provider: target?.label ?? "" })}
          </DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-9 pl-8 text-xs"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("searchPlaceholder")}
                value={search}
              />
            </div>
            <Button
              disabled={
                filteredModels.length === 0 || liveModelsQuery.isLoading
              }
              onClick={toggleSelectAllFiltered}
              size="sm"
              type="button"
              variant="outline"
            >
              {allFilteredSelected ? t("deselectAll") : t("selectAll")}
            </Button>
          </div>

          <div className="max-h-72 overflow-y-auto overflow-x-hidden rounded-lg border border-border">
            {(() => {
              if (liveModelsQuery.isLoading) {
                return (
                  <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground text-xs">
                    <Loader2Icon className="size-4 animate-spin" />
                    {t("loading")}
                  </div>
                )
              }
              if (liveModelsQuery.isError) {
                return (
                  <div className="px-4 py-8 text-center text-destructive text-xs">
                    {t("loadFailed")}
                  </div>
                )
              }
              if (filteredModels.length === 0) {
                return (
                  <div className="px-4 py-8 text-center text-muted-foreground text-xs">
                    {t("empty")}
                  </div>
                )
              }
              return (
                <div className="divide-y divide-border">
                  {filteredModels.map((model) => {
                    const checked = selectedIds.has(model.id)
                    const alreadyExists = existingModelIds.has(model.id)
                    const checkboxId = `import-model-${model.id}`
                    return (
                      <label
                        className={cn(
                          "flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-xs transition-colors hover:bg-muted/50",
                          checked && "bg-primary/5",
                        )}
                        htmlFor={checkboxId}
                        key={model.id}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <Checkbox
                            checked={checked}
                            id={checkboxId}
                            onCheckedChange={() => toggleModel(model.id)}
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium">
                                {model.label ?? model.id}
                              </span>
                              {model.capabilities?.role === "embedding" ? (
                                <Badge
                                  className="px-1.5 py-0 text-[10px]"
                                  variant="secondary"
                                >
                                  Embedding
                                </Badge>
                              ) : null}
                              {model.capabilities?.contextWindow ? (
                                <Badge
                                  className="px-1.5 py-0 text-[10px]"
                                  variant="secondary"
                                >
                                  {formatContextWindow(
                                    model.capabilities.contextWindow,
                                  )}
                                </Badge>
                              ) : null}
                              {model.capabilities?.supportsVision ? (
                                <Badge
                                  className="px-1.5 py-0 text-[10px]"
                                  variant="secondary"
                                >
                                  Vision
                                </Badge>
                              ) : null}
                              {model.capabilities?.supportsTools ? (
                                <Badge
                                  className="px-1.5 py-0 text-[10px]"
                                  variant="secondary"
                                >
                                  Tools
                                </Badge>
                              ) : null}
                              {model.capabilities?.supportsJsonMode ? (
                                <Badge
                                  className="px-1.5 py-0 text-[10px]"
                                  variant="secondary"
                                >
                                  JSON
                                </Badge>
                              ) : null}
                            </div>
                            <span className="truncate font-mono text-muted-foreground">
                              {model.id}
                            </span>
                          </div>
                        </div>
                        {alreadyExists ? (
                          <Badge className="shrink-0" variant="secondary">
                            {t("alreadyImported")}
                          </Badge>
                        ) : null}
                      </label>
                    )
                  })}
                </div>
              )
            })()}
          </div>
        </div>

        <DialogFooter>
          <Button
            disabled={importMutation.isPending}
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {tRoot("actions.cancel")}
          </Button>
          <Button
            disabled={selectedIds.size === 0 || importMutation.isPending}
            onClick={handleImport}
            type="button"
          >
            {importMutation.isPending ? (
              <Loader2Icon className="animate-spin" data-icon="inline-start" />
            ) : null}
            {t("importAction", { count: selectedIds.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function formatContextWindow(value: number | string): string {
  if (typeof value === "string") {
    return value
  }
  if (value >= 1_000_000) {
    return `${Math.round(value / 100_000) / 10}M`
  }
  if (value >= 1000) {
    return `${Math.round(value / 1000)}k`
  }
  return String(value)
}
