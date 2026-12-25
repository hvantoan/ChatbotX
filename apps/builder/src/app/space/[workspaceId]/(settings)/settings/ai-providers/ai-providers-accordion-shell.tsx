"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { ArrowLeftIcon } from "lucide-react"
import Link from "next/link"
import { useParams, useSelectedLayoutSegment } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { LinkPendingSpinner } from "@/components/navigation-pending"
import type { ProviderRowHealth } from "@/features/ai-providers/lib/row-health"
import { AI_PROVIDER_SETTINGS_REGISTRY } from "@/features/ai-providers/settings-registry"

type StatusKey = "healthy" | "temporary" | "invalidKey" | "empty"

const STATUS_BADGE_CLASS: Record<StatusKey, string> = {
  healthy: "bg-success/10 text-success",
  temporary: "bg-warning/15 text-warning",
  invalidKey: "bg-destructive/10 text-destructive",
  empty: "bg-muted text-muted-foreground",
}

const STATUS_DOT_CLASS: Record<StatusKey, string> = {
  healthy: "bg-success",
  temporary: "bg-warning",
  invalidKey: "bg-destructive",
  empty: "bg-muted-foreground/50",
}

/**
 * Shell V2 cho Settings → AI Providers: hiển thị đầy đủ trang index (mặc định
 * workspace & sức khỏe provider) cùng danh sách provider dạng card có badge
 * trạng thái, tránh việc RouteAccordionShell cũ ẩn mất nội dung page.tsx.
 */
export function AiProvidersAccordionShell({
  children,
  rowHealth,
}: {
  readonly children?: ReactNode
  readonly rowHealth?: ProviderRowHealth
}) {
  const t = useTranslations()
  const params = useParams<{ workspaceId: string }>()
  const activeSegment = useSelectedLayoutSegment()
  const basePath = `/space/${params.workspaceId}/settings/ai-providers`

  const statusOf = (slug: string): StatusKey => rowHealth?.[slug] ?? "empty"

  const renderBadge = (status: StatusKey) => (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-medium text-xs",
        STATUS_BADGE_CLASS[status],
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", STATUS_DOT_CLASS[status])}
      />
      {t(`settings.aiProvidersV2.status.${status}` as Parameters<typeof t>[0])}
    </span>
  )

  if (activeSegment) {
    const activeProvider = AI_PROVIDER_SETTINGS_REGISTRY.find(
      (provider) => provider.slug === activeSegment,
    )
    const status = statusOf(activeSegment)

    return (
      <div
        className="mx-auto flex max-w-4xl flex-col gap-5 pb-12"
        data-local-navigation-pending=""
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-border border-b pb-3">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              nativeButton={false}
              render={<Link href={basePath} prefetch={false} />}
              size="sm"
              variant="outline"
            >
              <ArrowLeftIcon className="size-4" />
              {t("settings.aiProvidersV2.backToAll")}
            </Button>
            {activeProvider && (
              <div className="flex min-w-0 items-center gap-2">
                <activeProvider.icon size={20} />
                <span className="truncate font-semibold text-sm">
                  {t(activeProvider.titleKey as Parameters<typeof t>[0])}
                </span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {renderBadge(status)}
            <LinkPendingSpinner />
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          {children}
        </div>
      </div>
    )
  }

  return (
    <div
      className="mx-auto flex max-w-4xl flex-col gap-6 pb-16"
      data-local-navigation-pending=""
    >
      {children}
    </div>
  )
}
