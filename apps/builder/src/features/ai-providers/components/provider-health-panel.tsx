"use client"

import type {
  AiProviderConnectionTestStatus,
  AiProviderHealthEntry,
  AiProviderHealthOverview,
  AiProviderHealthState,
} from "@inboxos.io/business"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@inboxos.io/ui/components/ui/alert"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { AlertTriangleIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { testAiProviderConnectionAction } from "../actions/test-connection.action"

type ProviderHealthPanelProps = {
  workspaceId: string
  overview: AiProviderHealthOverview
}

const STATE_KEY: Record<AiProviderHealthState, string> = {
  healthy: "aiProviders.health.state.healthy",
  invalidKey: "aiProviders.health.state.invalidKey",
  temporary: "aiProviders.health.state.temporary",
}

const STATE_DOT_CLASS: Record<AiProviderHealthState, string> = {
  healthy: "bg-emerald-500",
  invalidKey: "bg-destructive",
  temporary: "bg-amber-500",
}

const STATE_TEXT_CLASS: Record<AiProviderHealthState, string> = {
  healthy: "text-muted-foreground",
  invalidKey: "text-destructive",
  temporary: "text-amber-700 dark:text-amber-400",
}

const TEST_STATUS_KEY: Record<AiProviderConnectionTestStatus, string> = {
  ok: "aiProviders.health.test.ok",
  invalidKey: "aiProviders.health.test.invalidKey",
  unreachable: "aiProviders.health.test.unreachable",
  notConnected: "aiProviders.health.test.notConnected",
}

/**
 * Khối "Sức khỏe provider" trong Settings → AI Providers (CB-79): banner chỉ
 * hiện khi còn tối đa một provider dùng được, kèm trạng thái từng provider và
 * nút "Test connection" gửi một request thật.
 */
export function ProviderHealthPanel({
  workspaceId,
  overview,
}: ProviderHealthPanelProps) {
  const t = useTranslations()
  const format = useFormatter()
  const router = useRouter()
  const [pendingKey, setPendingKey] = useState<string | null>(null)

  const { executeAsync } = useAction(
    testAiProviderConnectionAction.bind(null, workspaceId),
  )

  const labelOf = (entry: AiProviderHealthEntry) =>
    entry.name ?? t(`aiProviders.${entry.provider}` as Parameters<typeof t>[0])

  const reasonOf = (reason: string) => {
    if (reason === "invalid_api_key") {
      return t("aiProviders.health.reason.invalidKey")
    }
    if (reason === "transport_timeout") {
      return t("aiProviders.health.reason.unreachable")
    }
    return t("aiProviders.health.reason.failures")
  }

  const reportStatus = (status: AiProviderConnectionTestStatus) => {
    const message = t(TEST_STATUS_KEY[status] as Parameters<typeof t>[0])
    if (status === "ok") {
      toast.success(message)
      return
    }
    toast.error(message)
  }

  const testConnection = async (entry: AiProviderHealthEntry) => {
    setPendingKey(entry.providerKey)
    try {
      const result = await executeAsync(
        entry.provider === "openaiCompatible"
          ? { integrationId: entry.integrationId as string }
          : { provider: entry.provider },
      )
      if (result?.data) {
        reportStatus(result.data.status)
        router.refresh()
        return
      }
      if (result?.serverError) {
        toast.error(result.serverError)
      }
    } finally {
      setPendingKey(null)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-medium text-sm">{t("aiProviders.health.title")}</h2>
      <p className="text-muted-foreground text-sm">
        {t("aiProviders.health.description")}
      </p>

      {overview.warning ? (
        <Alert className="border-amber-500/40 bg-amber-500/5" variant="warning">
          <AlertTriangleIcon />
          <AlertTitle>{t("aiProviders.health.bannerTitle")}</AlertTitle>
          <AlertDescription>
            {t("aiProviders.health.bannerDescription", {
              usable: overview.usableCount,
              total: overview.providers.length,
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      <ul className="flex flex-col gap-2">
        {overview.providers.map((entry) => {
          const isPending = pendingKey === entry.providerKey
          return (
            <li
              className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
              key={entry.providerKey}
            >
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      STATE_DOT_CLASS[entry.state],
                    )}
                  />
                  <span className="font-medium text-sm">{labelOf(entry)}</span>
                  <span
                    className={cn("text-xs", STATE_TEXT_CLASS[entry.state])}
                  >
                    {t(STATE_KEY[entry.state] as Parameters<typeof t>[0])}
                  </span>
                </div>
                {entry.reason ? (
                  <p className="text-muted-foreground text-xs">
                    {reasonOf(entry.reason)}
                  </p>
                ) : null}
                {entry.since ? (
                  <p className="text-muted-foreground text-xs">
                    {t("aiProviders.health.since", {
                      when: format.dateTime(new Date(entry.since), {
                        dateStyle: "short",
                        timeStyle: "short",
                      }),
                    })}
                  </p>
                ) : null}
              </div>
              <Button
                disabled={isPending}
                onClick={async () => {
                  await testConnection(entry)
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {isPending
                  ? t("aiProviders.health.testing")
                  : t("aiProviders.health.testAction")}
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
