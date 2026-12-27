"use client"

import type { WorkspaceAiModelProvider } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inboxos.io/ui/components/ui/popover"
import { cn } from "@inboxos.io/ui/lib/utils"
import { CheckIcon, ChevronsUpDownIcon, Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { connectClaudeAction } from "@/features/integration-claude/actions/connect.action"
import { connectDeepSeekAction } from "@/features/integration-deepseek/actions/connect.action"
import { connectGeminiAction } from "@/features/integration-gemini/actions/connect.action"
import { connectMuseAction } from "@/features/integration-muse/actions/connect.action"
import { connectOpenAIAction } from "@/features/integration-openai/actions/connect.action"
import { connectOpenaiCompatibleAction } from "@/features/integration-openai-compatible/actions/connect.action"
import { connectOpenRouterAction } from "@/features/integration-openrouter/actions/connect.action"

const PROVIDER_OPTIONS: readonly {
  value: WorkspaceAiModelProvider
  titleKey: string
}[] = [
  { value: "openai", titleKey: "aiProviders.openai" },
  { value: "gemini", titleKey: "aiProviders.gemini" },
  { value: "claude", titleKey: "aiProviders.claude" },
  { value: "deepseek", titleKey: "aiProviders.deepseek" },
  { value: "openrouter", titleKey: "aiProviders.openrouter" },
  { value: "muse", titleKey: "aiProviders.muse" },
  { value: "openaiCompatible", titleKey: "aiProviders.openaiCompatible" },
]

/**
 * Hộp thoại thống nhất để thêm hoặc kết nối lại AI provider ngay trên trang
 * `/settings/ai-providers` mà không phải chuyển route.
 */
export function AddProviderModal({
  workspaceId,
  open,
  onOpenChange,
  onConnected,
}: {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: () => void
}) {
  const t = useTranslations("settings.aiProvidersV2.addModal")
  const tRoot = useTranslations()
  const router = useRouter()

  const [provider, setProvider] = useState<WorkspaceAiModelProvider>("openai")
  const [providerMenuOpen, setProviderMenuOpen] = useState(false)
  const [providerSearch, setProviderSearch] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [name, setName] = useState("")
  const [baseURL, setBaseURL] = useState("")
  const [defaultModel, setDefaultModel] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const filteredProviders = useMemo(() => {
    const query = providerSearch.trim().toLowerCase()
    if (!query) {
      return PROVIDER_OPTIONS
    }
    return PROVIDER_OPTIONS.filter((item) => {
      const label = tRoot(item.titleKey as Parameters<typeof tRoot>[0])
      return (
        label.toLowerCase().includes(query) ||
        item.value.toLowerCase().includes(query)
      )
    })
  }, [providerSearch, tRoot])

  const selectedLabel = tRoot(
    (PROVIDER_OPTIONS.find((item) => item.value === provider)?.titleKey ??
      "aiProviders.openai") as Parameters<typeof tRoot>[0],
  )

  const resetForm = () => {
    setApiKey("")
    setName("")
    setBaseURL("")
    setDefaultModel("")
    setErrorMessage(null)
    setProviderSearch("")
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetForm()
    }
    onOpenChange(nextOpen)
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setErrorMessage(null)

    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      setErrorMessage(t("apiKeyRequired"))
      return
    }

    if (provider === "openaiCompatible") {
      if (!name.trim()) {
        setErrorMessage(t("nameRequired"))
        return
      }
      if (!baseURL.trim()) {
        setErrorMessage(t("baseUrlRequired"))
        return
      }
    }

    setIsSubmitting(true)
    try {
      const result = await dispatchConnectAction({
        workspaceId,
        provider,
        apiKey: trimmedKey,
        name: name.trim(),
        baseURL: baseURL.trim(),
        defaultModel: defaultModel.trim() || undefined,
      })

      if (result?.serverError) {
        setErrorMessage(result.serverError)
        return
      }

      if (result?.validationErrors) {
        const firstError = extractFirstValidationError(result.validationErrors)
        setErrorMessage(firstError ?? t("saveFailed"))
        return
      }

      toast.success(t("saved", { provider: selectedLabel }))
      resetForm()
      onOpenChange(false)
      onConnected?.()
      router.refresh()
    } catch {
      setErrorMessage(t("saveFailed"))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <div className="flex flex-col gap-1.5">
            <Label>{t("providerLabel")}</Label>
            <Popover onOpenChange={setProviderMenuOpen} open={providerMenuOpen}>
              <PopoverTrigger
                render={
                  <Button
                    className="w-full justify-between font-normal"
                    type="button"
                    variant="outline"
                  />
                }
              >
                <span className="truncate">{selectedLabel}</span>
                <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-(--anchor-width) p-2"
                sideOffset={6}
              >
                <Input
                  className="mb-2 h-8 text-xs"
                  onChange={(event) => setProviderSearch(event.target.value)}
                  placeholder={t("providerSearchPlaceholder")}
                  value={providerSearch}
                />
                <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                  {filteredProviders.map((item) => {
                    const label = tRoot(
                      item.titleKey as Parameters<typeof tRoot>[0],
                    )
                    const active = item.value === provider
                    return (
                      <button
                        className={cn(
                          "flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted",
                          active && "bg-primary/10 font-medium text-primary",
                        )}
                        key={item.value}
                        onClick={() => {
                          setProvider(item.value)
                          setProviderMenuOpen(false)
                          setErrorMessage(null)
                        }}
                        type="button"
                      >
                        <span>{label}</span>
                        {active ? <CheckIcon className="size-3.5" /> : null}
                      </button>
                    )
                  })}
                </div>
              </PopoverContent>
            </Popover>
          </div>

          {provider === "openaiCompatible" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ai-provider-name">{t("nameLabel")}</Label>
                <Input
                  id="ai-provider-name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("namePlaceholder")}
                  value={name}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ai-provider-base-url">
                  {t("baseUrlLabel")}
                </Label>
                <Input
                  id="ai-provider-base-url"
                  onChange={(event) => setBaseURL(event.target.value)}
                  placeholder="https://api.example.com/v1"
                  value={baseURL}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ai-provider-default-model">
                  {t("defaultModelLabel")}
                </Label>
                <Input
                  id="ai-provider-default-model"
                  onChange={(event) => setDefaultModel(event.target.value)}
                  placeholder={t("defaultModelPlaceholder")}
                  value={defaultModel}
                />
              </div>
            </>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ai-provider-api-key">{t("apiKeyLabel")}</Label>
            <Input
              autoComplete="off"
              id="ai-provider-api-key"
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="sk-..."
              type="password"
              value={apiKey}
            />
          </div>

          {errorMessage ? (
            <p className="text-destructive text-xs">{errorMessage}</p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={isSubmitting}
              onClick={() => handleOpenChange(false)}
              type="button"
              variant="outline"
            >
              {tRoot("actions.cancel")}
            </Button>
            <Button disabled={isSubmitting} type="submit">
              {isSubmitting ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : null}
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

async function dispatchConnectAction(input: {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  apiKey: string
  name: string
  baseURL: string
  defaultModel?: string
}) {
  switch (input.provider) {
    case "openai":
      return await connectOpenAIAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "gpt-5.4-mini",
        temperature: 0.4,
        maxOutputTokens: 1024,
      })
    case "gemini":
      return await connectGeminiAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "gemini-3.5-flash",
        temperature: 0.4,
        maxOutputTokens: 1024,
      })
    case "claude":
      return await connectClaudeAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "claude-sonnet-4-6",
        temperature: 0.4,
        maxOutputTokens: 1024,
      })
    case "deepseek":
      return await connectDeepSeekAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "deepseek-v4-flash",
        temperature: 0.4,
        maxOutputTokens: 1024,
      })
    case "openrouter":
      return await connectOpenRouterAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "openai/gpt-5.4-mini",
        temperature: 0.7,
        maxOutputTokens: 1024,
      })
    case "muse":
      return await connectMuseAction(input.workspaceId, {
        apiKey: input.apiKey,
        model: "muse-spark-1.3",
        temperature: 0.4,
        maxOutputTokens: 4096,
      })
    case "openaiCompatible":
      return await connectOpenaiCompatibleAction(input.workspaceId, {
        apiKey: input.apiKey,
        name: input.name,
        baseURL: input.baseURL,
        defaultModel: input.defaultModel,
        preset: "custom",
        autoReply: false,
        enabled: true,
      })
    default: {
      const unreachable: never = input.provider
      throw new Error(`Unsupported provider: ${String(unreachable)}`)
    }
  }
}

function extractFirstValidationError(errors: unknown): string | null {
  if (!errors || typeof errors !== "object") {
    return null
  }
  const record = errors as Record<string, unknown>
  if (Array.isArray(record._errors) && typeof record._errors[0] === "string") {
    return record._errors[0]
  }
  for (const value of Object.values(record)) {
    const nested = extractFirstValidationError(value)
    if (nested) {
      return nested
    }
  }
  return null
}
