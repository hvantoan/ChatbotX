"use client"

import { Input } from "@inboxos.io/ui/components/ui/input"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { cn } from "@inboxos.io/ui/lib/utils"
import {
  BotIcon,
  PauseCircleIcon,
  PlugIcon,
  SearchIcon,
  SettingsIcon,
  Share2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
} from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"

const GENERAL_TAB_VALUE = "general"

type SettingsNavItem = {
  value: string
  label: string
  icon: typeof SettingsIcon
}

type SettingsNavGroup = {
  id: string
  label: string
  items: SettingsNavItem[]
}

/**
 * Điều hướng phụ dạng sidebar theo 3 nhóm cho trang Cài đặt,
 * thay thế thanh 8 tab ngang dễ tràn màn hình; trên mobile tự thu gọn thành dải tab cuộn ngang.
 */
export function SettingsTab({
  scheduledForDeletion = false,
}: {
  scheduledForDeletion?: boolean
}) {
  const t = useTranslations()
  const pathname = usePathname()
  const workspaceId = useWorkspaceId()
  const [search, setSearch] = useState("")

  const groups = useMemo<SettingsNavGroup[]>(
    () => [
      {
        id: "workspace",
        label: t("settings.nav.groups.workspace"),
        items: [
          {
            value: "general",
            label: t("settings.nav.items.general"),
            icon: SettingsIcon,
          },
          {
            value: "admins",
            label: t("settings.nav.items.admins"),
            icon: ShieldCheckIcon,
          },
          {
            value: "inbox-teams",
            label: t("settings.nav.items.inboxTeams"),
            icon: UsersIcon,
          },
        ],
      },
      {
        id: "channels",
        label: t("settings.nav.groups.channels"),
        items: [
          {
            value: "channels",
            label: t("settings.nav.items.channels"),
            icon: Share2Icon,
          },
          {
            value: "integrations",
            label: t("settings.nav.items.integrations"),
            icon: PlugIcon,
          },
        ],
      },
      {
        id: "ai",
        label: t("settings.nav.groups.ai"),
        items: [
          {
            value: "ai-providers",
            label: t("settings.nav.items.aiProviders"),
            icon: SparklesIcon,
          },
          {
            value: "ai-pause",
            label: t("settings.nav.items.aiPause"),
            icon: PauseCircleIcon,
          },
          {
            value: "master-agent",
            label: t("settings.nav.items.masterAgent"),
            icon: BotIcon,
          },
        ],
      },
    ],
    [t],
  )

  const activeTab = useMemo(() => {
    const segments = pathname.split("/")
    const settingsIndex = segments.indexOf("settings")
    return settingsIndex === -1 ? undefined : segments[settingsIndex + 1]
  }, [pathname])

  const normalizedSearch = search.trim().toLowerCase()
  const filteredGroups = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              !normalizedSearch ||
              item.label.toLowerCase().includes(normalizedSearch),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [groups, normalizedSearch],
  )

  const allItems = useMemo(
    () => groups.flatMap((group) => group.items),
    [groups],
  )

  const renderDesktopItem = (item: SettingsNavItem) => {
    const Icon = item.icon
    const isActive = activeTab === item.value
    const isDisabled = scheduledForDeletion && item.value !== GENERAL_TAB_VALUE
    const href = `/space/${workspaceId}/settings/${item.value}`

    const content = (
      <span
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 font-medium text-sm transition-colors",
          isActive
            ? "bg-primary/10 text-primary"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
          isDisabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
        )}
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{item.label}</span>
      </span>
    )

    if (isDisabled) {
      return (
        <Tooltip key={item.value}>
          <TooltipTrigger render={<span className="block" />}>
            {content}
          </TooltipTrigger>
          <TooltipContent>
            {t("workspace.deletion.navDisabledTooltip")}
          </TooltipContent>
        </Tooltip>
      )
    }

    return (
      <Link className="block" href={href} key={item.value}>
        {content}
      </Link>
    )
  }

  return (
    <>
      <aside className="hidden w-56 shrink-0 flex-col gap-4 border-border border-r pr-4 md:flex">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("settings.nav.searchPlaceholder")}
            className="h-8 pl-8 text-xs"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("settings.nav.searchPlaceholder")}
            value={search}
          />
        </div>
        <nav className="flex flex-col gap-5">
          {filteredGroups.length > 0 ? (
            filteredGroups.map((group) => (
              <div className="flex flex-col gap-1" key={group.id}>
                <p className="px-2.5 font-semibold text-muted-foreground text-xs uppercase tracking-wide">
                  {group.label}
                </p>
                {group.items.map(renderDesktopItem)}
              </div>
            ))
          ) : (
            <p className="px-2.5 text-muted-foreground text-xs">
              {t("settings.nav.empty")}
            </p>
          )}
        </nav>
      </aside>

      <nav className="flex items-center gap-1 overflow-x-auto whitespace-nowrap border-border border-b pb-2 md:hidden">
        {allItems.map((item) => {
          const isActive = activeTab === item.value
          const isDisabled =
            scheduledForDeletion && item.value !== GENERAL_TAB_VALUE
          if (isDisabled) {
            return (
              <span
                className="rounded-md px-3 py-1.5 font-medium text-muted-foreground text-xs opacity-50"
                key={item.value}
              >
                {item.label}
              </span>
            )
          }
          return (
            <Link
              className={cn(
                "rounded-md px-3 py-1.5 font-medium text-xs transition-colors",
                isActive
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
              href={`/space/${workspaceId}/settings/${item.value}`}
              key={item.value}
            >
              {item.label}
            </Link>
          )
        })}
      </nav>
    </>
  )
}
