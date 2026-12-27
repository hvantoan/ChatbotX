"use client"

import type { ChannelType } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { cn } from "@inboxos.io/ui/lib/utils"
import { ArrowLeftIcon } from "lucide-react"
import Link from "next/link"
import { useParams, useSelectedLayoutSegment } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useMemo, useState } from "react"
import { LinkPendingSpinner } from "@/components/navigation-pending"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"

type ChannelsAccordionShellProps = {
  readonly children?: ReactNode
  readonly connectedCounts: Record<string, number>
  readonly visibleChannels: ChannelType[]
}

type ChannelFilter = "all" | "connected" | "disconnected"

/**
 * Hiển thị danh sách kênh dạng lưới card có bộ lọc trạng thái kết nối;
 * khi mở một kênh cụ thể sẽ render trang chi tiết của kênh đó và nút quay lại lưới.
 */
export function ChannelsAccordionShell({
  children,
  connectedCounts,
  visibleChannels,
}: ChannelsAccordionShellProps) {
  const t = useTranslations()
  const params = useParams<{ workspaceId: string }>()
  const activeSegment = useSelectedLayoutSegment()
  const [filter, setFilter] = useState<ChannelFilter>("all")
  const basePath = `/space/${params.workspaceId}/settings/channels`

  const stats = useMemo(() => {
    let connected = 0
    for (const channel of visibleChannels) {
      if ((connectedCounts[channel] ?? 0) > 0) {
        connected += 1
      }
    }
    return {
      all: visibleChannels.length,
      connected,
      disconnected: visibleChannels.length - connected,
    }
  }, [connectedCounts, visibleChannels])

  const filteredChannels = useMemo(
    () =>
      visibleChannels.filter((channel) => {
        const count = connectedCounts[channel] ?? 0
        if (filter === "connected") {
          return count > 0
        }
        if (filter === "disconnected") {
          return count === 0
        }
        return true
      }),
    [connectedCounts, filter, visibleChannels],
  )

  if (activeSegment) {
    return (
      <div className="flex flex-col gap-4" data-local-navigation-pending="">
        <div className="flex items-center justify-between gap-3 border-border border-b pb-3">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              nativeButton={false}
              render={<Link href={basePath} prefetch={false} />}
              size="sm"
              variant="outline"
            >
              <ArrowLeftIcon className="size-4" />
              {t("settings.channelsGrid.backToAll")}
            </Button>
            <InboxIcon
              channel={activeSegment as ChannelType}
              labelClassName="font-semibold"
              size="medium"
            />
          </div>
          <LinkPendingSpinner />
        </div>
        <div>{children}</div>
      </div>
    )
  }

  const filterTabs: { id: ChannelFilter; label: string }[] = [
    {
      id: "all",
      label: t("settings.channelsGrid.filters.all", { count: stats.all }),
    },
    {
      id: "connected",
      label: t("settings.channelsGrid.filters.connected", {
        count: stats.connected,
      }),
    },
    {
      id: "disconnected",
      label: t("settings.channelsGrid.filters.disconnected", {
        count: stats.disconnected,
      }),
    },
  ]

  return (
    <div className="flex flex-col gap-5" data-local-navigation-pending="">
      <div className="flex flex-wrap items-end justify-between gap-3 border-border border-b pb-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-lg tracking-tight">
            {t("settings.channelsGrid.title")}
          </h2>
          <p className="text-muted-foreground text-xs">
            {t("settings.channelsGrid.description")}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5 text-xs">
          {filterTabs.map((tab) => (
            <button
              className={cn(
                "rounded-md px-2.5 py-1 font-medium transition-colors",
                filter === tab.id
                  ? "border border-border bg-card text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              key={tab.id}
              onClick={() => setFilter(tab.id)}
              type="button"
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filteredChannels.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredChannels.map((channel) => {
            const count = connectedCounts[channel] ?? 0
            const isConnected = count > 0
            return (
              <Link
                className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/40"
                href={`${basePath}/${channel}`}
                key={channel}
                prefetch={false}
              >
                <div className="flex items-center justify-between gap-2">
                  <InboxIcon
                    channel={channel}
                    labelClassName="font-semibold"
                    size="large"
                  />
                  <LinkPendingSpinner />
                </div>
                <div className="flex items-center justify-between gap-2 border-border border-t pt-3">
                  {isConnected ? (
                    <span className="rounded-md bg-success/10 px-2 py-0.5 font-medium text-success text-xs tabular-nums">
                      {t("settings.channelsGrid.connectedCount", { count })}
                    </span>
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      {t("settings.channelsGrid.notConnected")}
                    </span>
                  )}
                  <span
                    className={cn(
                      "rounded-md px-2.5 py-1 font-medium text-xs",
                      isConnected
                        ? "border border-border text-foreground"
                        : "bg-primary text-primary-foreground",
                    )}
                  >
                    {isConnected
                      ? t("settings.channelsGrid.manage")
                      : t("settings.channelsGrid.connect")}
                  </span>
                </div>
              </Link>
            )
          })}
        </div>
      ) : (
        <p className="py-8 text-center text-muted-foreground text-sm">
          {t("settings.channelsGrid.empty")}
        </p>
      )}
    </div>
  )
}
