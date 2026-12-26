"use client"

import type {
  WorkspaceAiModelProvider,
  WorkspaceAiModelRole,
} from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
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
import { Label } from "@inboxos.io/ui/components/ui/label"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"

export type ManualModelTarget = {
  provider: WorkspaceAiModelProvider
  integrationId?: string
  label: string
  editing?: Omit<WorkspaceAiModelModel, "workspaceId"> | null
}

const ROLE_OPTIONS: readonly WorkspaceAiModelRole[] = [
  "both",
  "classify",
  "llm",
  "embedding",
]

/**
 * Hộp thoại thêm hoặc chỉnh sửa model thủ công với thông số năng lực chi tiết.
 */
export function ManualModelModal({
  workspaceId,
  target,
  open,
  onOpenChange,
}: {
  workspaceId: string
  target: ManualModelTarget | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("settings.aiProvidersV2.manualModal")
  const tRoot = useTranslations()
  const queryClient = useQueryClient()

  const [modelId, setModelId] = useState("")
  const [label, setLabel] = useState("")
  const [contextWindow, setContextWindow] = useState("")
  const [maxOutputTokens, setMaxOutputTokens] = useState("")
  const [role, setRole] = useState<WorkspaceAiModelRole>("both")
  const [supportsVision, setSupportsVision] = useState(false)
  const [supportsTools, setSupportsTools] = useState(true)
  const [supportsJsonMode, setSupportsJsonMode] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!(open && target)) {
      return
    }
    const editing = target.editing
    if (editing) {
      setModelId(editing.modelId)
      setLabel(editing.label)
      setContextWindow(
        editing.capabilities.contextWindow === undefined
          ? ""
          : String(editing.capabilities.contextWindow),
      )
      setMaxOutputTokens(
        editing.capabilities.maxOutputTokens === undefined
          ? ""
          : String(editing.capabilities.maxOutputTokens),
      )
      setRole(editing.capabilities.role ?? "both")
      setSupportsVision(Boolean(editing.capabilities.supportsVision))
      setSupportsTools(editing.capabilities.supportsTools ?? true)
      setSupportsJsonMode(Boolean(editing.capabilities.supportsJsonMode))
    } else {
      setModelId("")
      setLabel("")
      setContextWindow("")
      setMaxOutputTokens("")
      setRole("both")
      setSupportsVision(false)
      setSupportsTools(true)
      setSupportsJsonMode(false)
    }
    setErrorMessage(null)
  }, [open, target])

  const upsertMutation = useMutation(
    orpc.aiProvidersAPIs.upsertWorkspaceAiModelAPI.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: orpc.aiProvidersAPIs.listWorkspaceAiModelsAPI.key(),
        })
        toast.success(t("saved"))
        onOpenChange(false)
      },
      onError: () => {
        toast.error(t("saveFailed"))
      },
    }),
  )

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!target) {
      return
    }
    const trimmedId = modelId.trim()
    if (!trimmedId) {
      setErrorMessage(t("modelIdRequired"))
      return
    }
    setErrorMessage(null)
    upsertMutation.mutate({
      workspaceId,
      provider: target.provider,
      integrationId: target.integrationId,
      modelId: trimmedId,
      label: label.trim() || trimmedId,
      capabilities: {
        contextWindow: contextWindow.trim() || undefined,
        maxOutputTokens:
          role === "embedding"
            ? undefined
            : maxOutputTokens.trim() || undefined,
        role,
        supportsVision: role === "embedding" ? false : supportsVision,
        supportsTools: role === "embedding" ? false : supportsTools,
        supportsJsonMode: role === "embedding" ? false : supportsJsonMode,
      },
      enabled: target.editing?.enabled ?? true,
    })
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {target?.editing
              ? t("editTitle", { provider: target.label })
              : t("title", { provider: target?.label ?? "" })}
          </DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="manual-model-id">{t("modelIdLabel")}</Label>
            <Input
              disabled={Boolean(target?.editing)}
              id="manual-model-id"
              onChange={(event) => setModelId(event.target.value)}
              placeholder="gpt-4o-mini"
              value={modelId}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="manual-model-label">{t("labelLabel")}</Label>
            <Input
              id="manual-model-label"
              onChange={(event) => setLabel(event.target.value)}
              placeholder="GPT-4o mini"
              value={label}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="manual-model-context">
                {t("contextWindowLabel")}
              </Label>
              <Input
                id="manual-model-context"
                onChange={(event) => setContextWindow(event.target.value)}
                placeholder="128k"
                value={contextWindow}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="manual-model-output">
                {t("maxOutputTokensLabel")}
              </Label>
              <Input
                id="manual-model-output"
                onChange={(event) => setMaxOutputTokens(event.target.value)}
                placeholder="8192"
                value={maxOutputTokens}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>{t("roleLabel")}</Label>
            <div className="flex gap-1.5">
              {ROLE_OPTIONS.map((option) => (
                <button
                  className={cn(
                    "flex-1 rounded-md border px-2.5 py-1.5 font-medium text-xs transition-colors",
                    role === option
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                  key={option}
                  onClick={() => setRole(option)}
                  type="button"
                >
                  {t(`roles.${option}` as Parameters<typeof t>[0])}
                </button>
              ))}
            </div>
          </div>

          {role === "embedding" ? null : (
            <div className="flex flex-col gap-2">
              <Label>{t("capabilitiesLabel")}</Label>
              <div className="flex flex-wrap gap-4">
                <label
                  className="flex cursor-pointer items-center gap-2 text-xs"
                  htmlFor="manual-model-vision"
                >
                  <Checkbox
                    checked={supportsVision}
                    id="manual-model-vision"
                    onCheckedChange={(checked) =>
                      setSupportsVision(Boolean(checked))
                    }
                  />
                  <span>{t("vision")}</span>
                </label>
                <label
                  className="flex cursor-pointer items-center gap-2 text-xs"
                  htmlFor="manual-model-tools"
                >
                  <Checkbox
                    checked={supportsTools}
                    id="manual-model-tools"
                    onCheckedChange={(checked) =>
                      setSupportsTools(Boolean(checked))
                    }
                  />
                  <span>{t("tools")}</span>
                </label>
                <label
                  className="flex cursor-pointer items-center gap-2 text-xs"
                  htmlFor="manual-model-json"
                >
                  <Checkbox
                    checked={supportsJsonMode}
                    id="manual-model-json"
                    onCheckedChange={(checked) =>
                      setSupportsJsonMode(Boolean(checked))
                    }
                  />
                  <span>{t("jsonMode")}</span>
                </label>
              </div>
            </div>
          )}

          {errorMessage ? (
            <p className="text-destructive text-xs">{errorMessage}</p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={upsertMutation.isPending}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {tRoot("actions.cancel")}
            </Button>
            <Button disabled={upsertMutation.isPending} type="submit">
              {upsertMutation.isPending ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : null}
              {tRoot("actions.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
