"use client"

import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@inboxos.io/ui/components/ui/accordion"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@inboxos.io/ui/components/ui/avatar"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { normalizeForMatch } from "@inboxos.io/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, Loader2Icon, RefreshCwIcon, SearchIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { senderInitials } from "@/features/messages/lib/zalo-group-content"
import { refreshZaloPersonalGroupMembersAction } from "../actions/group-members.action"
import {
  fetchZaloPersonalGroupMembers,
  zaloPersonalGroupMembersQueryKey,
} from "../lib/group-members-query"

const ROLE_KEY_BY_ROLE = {
  owner: "fields.zalo_personal.groupMembers.roleOwner",
  admin: "fields.zalo_personal.groupMembers.roleAdmin",
  member: "fields.zalo_personal.groupMembers.roleMember",
} as const

const ROLE_BADGE_CLASS = {
  owner: "bg-primary/10 text-primary",
  admin: "bg-muted text-muted-foreground",
} as const

const WARNING_CALLOUT_CLASS =
  "rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-warning text-xs"

export function ZaloPersonalMembersAccordionItem({
  workspaceId,
  inboxId,
  groupId,
}: {
  workspaceId: string
  inboxId: string
  groupId: string
}) {
  const t = useTranslations()
  const formatter = useFormatter()
  const queryClient = useQueryClient()
  const [, copyToClipboard] = useCopyToClipboard()
  const [search, setSearch] = useState("")
  const [refreshPending, setRefreshPending] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const queryKey = zaloPersonalGroupMembersQueryKey(
    workspaceId,
    inboxId,
    groupId,
  )

  const query = useQuery({
    queryKey,
    queryFn: () =>
      fetchZaloPersonalGroupMembers({
        workspaceId,
        inboxId,
        groupId,
        fallbackErrorMessage: t("fields.zalo_personal.groupMembers.loadError"),
      }),
  })
  const data = query.data
  const cooldownUntilMs = data?.refreshCooldownUntil
    ? new Date(data.refreshCooldownUntil).getTime()
    : 0
  const cooldownRemainingMs = Math.max(0, cooldownUntilMs - now)

  useEffect(() => {
    if (cooldownUntilMs <= Date.now()) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [cooldownUntilMs])

  const handleRefresh = useCallback(async () => {
    setRefreshPending(true)
    try {
      const result = await refreshZaloPersonalGroupMembersAction(workspaceId, {
        inboxId,
        groupId,
      })
      if (!result?.data) {
        throw new Error(
          result?.serverError ??
            t("fields.zalo_personal.groupMembers.loadError"),
        )
      }
      queryClient.setQueryData(queryKey, result.data)
      setNow(Date.now())
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t("fields.zalo_personal.groupMembers.loadError"),
      )
    } finally {
      setRefreshPending(false)
    }
  }, [groupId, inboxId, queryClient, queryKey, t, workspaceId])

  const filteredMembers = useMemo(() => {
    const members = data?.members ?? []
    const needle = normalizeForMatch(search.trim())
    if (!needle) {
      return members
    }
    return members.filter(
      (member) =>
        normalizeForMatch(member.displayName).includes(needle) ||
        normalizeForMatch(member.zaloName).includes(needle) ||
        normalizeForMatch(member.uid).includes(needle),
    )
  }, [data?.members, search])

  let totalCount = 0
  if (data) {
    totalCount =
      data.group.totalMember > 0 ? data.group.totalMember : data.members.length
  }

  return (
    <AccordionItem
      className="transition-all hover:data-open:rounded-none"
      value="zaloGroupMembers"
    >
      <AccordionTrigger className="rounded-none p-2 transition-all">
        <div className="flex items-center gap-2">
          {t("fields.zalo_personal.groupMembers.tabTitle", {
            count: totalCount,
          })}
        </div>
      </AccordionTrigger>
      <AccordionContent className="pb-2">
        <div className="flex flex-col gap-1.5 px-1 pt-0.5 text-sm">
          <div className="flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <SearchIcon className="absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 ps-7 text-xs"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t(
                  "fields.zalo_personal.groupMembers.searchPlaceholder",
                )}
                value={search}
              />
            </div>
            <Button
              aria-label={
                cooldownRemainingMs > 0
                  ? t("fields.zalo_personal.groupMembers.refreshCooldown", {
                      seconds: Math.ceil(cooldownRemainingMs / 1000),
                    })
                  : t("fields.zalo_personal.groupMembers.refresh")
              }
              className={
                cooldownRemainingMs > 0
                  ? "h-8 shrink-0 px-2 text-xs"
                  : "size-8 shrink-0"
              }
              disabled={
                refreshPending || query.isFetching || cooldownRemainingMs > 0
              }
              onClick={handleRefresh}
              size={cooldownRemainingMs > 0 ? "sm" : "icon"}
              title={
                cooldownRemainingMs > 0
                  ? t("fields.zalo_personal.groupMembers.refreshCooldown", {
                      seconds: Math.ceil(cooldownRemainingMs / 1000),
                    })
                  : t("fields.zalo_personal.groupMembers.refresh")
              }
              type="button"
              variant="outline"
            >
              <RefreshCwIcon
                className={
                  refreshPending ? "size-3.5 animate-spin" : "size-3.5"
                }
              />
              {cooldownRemainingMs > 0 ? (
                <span>{`${Math.ceil(cooldownRemainingMs / 1000)}s`}</span>
              ) : null}
            </Button>
          </div>

          {data ? (
            <div className="px-0.5 text-[11px] text-muted-foreground">
              {data.syncedAt
                ? t("fields.zalo_personal.groupMembers.syncedAt", {
                    time: formatter.dateTime(new Date(data.syncedAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  })
                : t("fields.zalo_personal.groupMembers.neverSynced")}
            </div>
          ) : null}

          {data?.staleReason === "session_disconnected" ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.staleSession")}
            </div>
          ) : null}
          {data?.staleReason === "rate_limited" ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.rateLimited")}
            </div>
          ) : null}
          {data?.staleReason === "upstream_error" ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.upstreamError")}
            </div>
          ) : null}
          {data?.isStale && !data.staleReason ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.staleNotice")}
            </div>
          ) : null}
          {data?.group.isTruncated ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.partialNotice", {
                returned:
                  data.group.returnedCount > 0
                    ? data.group.returnedCount
                    : data.members.length,
                total: data.group.totalMember,
              })}
            </div>
          ) : null}
          {data?.membershipStatus === "left" ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.membershipLeft")}
            </div>
          ) : null}
          {data?.membershipStatus === "not_found" ? (
            <div className={WARNING_CALLOUT_CLASS}>
              {t("fields.zalo_personal.groupMembers.membershipNotFound")}
            </div>
          ) : null}

          {query.isPending ? (
            <div className="flex justify-center py-4">
              <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : null}
          {query.isError && !data ? (
            <div className="flex items-center gap-2 text-muted-foreground text-xs">
              <span>{t("fields.zalo_personal.groupMembers.loadError")}</span>
              <Button
                onClick={() => query.refetch()}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("fields.zalo_personal.groupMembers.retry")}
              </Button>
            </div>
          ) : null}
          {data && data.members.length === 0 ? (
            <div className="px-0.5 text-muted-foreground text-xs">
              {t("fields.zalo_personal.groupMembers.empty")}
            </div>
          ) : null}
          {data && data.members.length > 0 && filteredMembers.length === 0 ? (
            <div className="px-0.5 text-muted-foreground text-xs">
              {t("fields.zalo_personal.groupMembers.searchEmpty")}
            </div>
          ) : null}

          {filteredMembers.length > 0 ? (
            <div className="scrollbar-thin-autohide flex max-h-72 flex-col gap-0.5 overflow-y-auto">
              {filteredMembers.map((member) => (
                <div
                  className="group/member flex items-center gap-2 rounded-md px-1 py-1.5 transition-colors hover:bg-muted/60"
                  key={member.uid}
                >
                  <Avatar className="size-7 shrink-0">
                    {member.avatar ? (
                      <AvatarImage alt="" src={member.avatar} />
                    ) : null}
                    <AvatarFallback className="text-[10px]">
                      {senderInitials(member.displayName, member.uid)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex min-w-0 flex-1 flex-col leading-tight">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="truncate font-medium text-[12.5px]"
                        title={member.displayName}
                      >
                        {member.displayName}
                      </span>
                      {member.role === "owner" || member.role === "admin" ? (
                        <Badge
                          className={`shrink-0 border-0 px-1.5 py-0 font-medium text-[10px] leading-4 ${ROLE_BADGE_CLASS[member.role]}`}
                          variant="secondary"
                        >
                          {t(ROLE_KEY_BY_ROLE[member.role])}
                        </Badge>
                      ) : null}
                    </div>
                    {member.zaloName &&
                    member.zaloName !== member.displayName ? (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {member.zaloName}
                      </span>
                    ) : null}
                    <span className="truncate font-mono text-[10.5px] text-muted-foreground">
                      {member.uid}
                    </span>
                  </div>
                  <Button
                    aria-label={t("fields.zalo_personal.groupMembers.copyUid")}
                    className="size-6 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/member:opacity-100"
                    onClick={() => {
                      copyToClipboard(member.uid).catch(() => undefined)
                      toast.success(
                        t("fields.zalo_personal.groupMembers.uidCopied"),
                      )
                    }}
                    size="icon"
                    title={t("fields.zalo_personal.groupMembers.copyUid")}
                    type="button"
                    variant="ghost"
                  >
                    <CopyIcon className="size-3" />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
