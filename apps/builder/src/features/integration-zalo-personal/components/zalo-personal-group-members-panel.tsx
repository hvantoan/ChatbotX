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
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { normalizeForMatch } from "@inboxos.io/utils"
import { CopyIcon, Loader2Icon, RefreshCwIcon, SearchIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { senderInitials } from "@/features/messages/lib/zalo-group-content"
import {
  listZaloPersonalGroupMembersAction,
  refreshZaloPersonalGroupMembersAction,
} from "../actions/group-members.action"

const ROLE_KEY_BY_ROLE = {
  owner: "fields.zalo_personal.groupMembers.roleOwner",
  admin: "fields.zalo_personal.groupMembers.roleAdmin",
  member: "fields.zalo_personal.groupMembers.roleMember",
} as const

const groupMembersQueryKey = (
  workspaceId: string,
  inboxId: string,
  groupId: string,
) => ["zalo-personal-group-members", workspaceId, inboxId, groupId] as const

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
  const queryKey = groupMembersQueryKey(workspaceId, inboxId, groupId)

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const result = await listZaloPersonalGroupMembersAction(workspaceId, {
        inboxId,
        groupId,
      })
      if (!result?.data) {
        throw new Error(
          result?.serverError ??
            t("fields.zalo_personal.groupMembers.loadError"),
        )
      }
      return result.data
    },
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
      <AccordionContent>
        <div className="flex flex-col gap-2 p-2 text-sm">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="ps-7"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t(
                  "fields.zalo_personal.groupMembers.searchPlaceholder",
                )}
                value={search}
              />
            </div>
            <Button
              disabled={
                refreshPending || query.isFetching || cooldownRemainingMs > 0
              }
              onClick={handleRefresh}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCwIcon
                className={
                  refreshPending ? "size-3.5 animate-spin" : "size-3.5"
                }
              />
              {cooldownRemainingMs > 0
                ? t("fields.zalo_personal.groupMembers.refreshCooldown", {
                    seconds: Math.ceil(cooldownRemainingMs / 1000),
                  })
                : t("fields.zalo_personal.groupMembers.refresh")}
            </Button>
          </div>

          {data ? (
            <div className="text-muted-foreground text-xs">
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
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.staleSession")}
            </div>
          ) : null}
          {data?.staleReason === "rate_limited" ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.rateLimited")}
            </div>
          ) : null}
          {data?.staleReason === "upstream_error" ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.upstreamError")}
            </div>
          ) : null}
          {data?.isStale && !data.staleReason ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.staleNotice")}
            </div>
          ) : null}
          {data?.group.isTruncated ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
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
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.membershipLeft")}
            </div>
          ) : null}
          {data?.membershipStatus === "not_found" ? (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 text-xs">
              {t("fields.zalo_personal.groupMembers.membershipNotFound")}
            </div>
          ) : null}

          {query.isPending ? (
            <div className="flex justify-center py-4">
              <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : null}
          {query.isError && !data ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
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
            <div className="text-muted-foreground text-xs">
              {t("fields.zalo_personal.groupMembers.empty")}
            </div>
          ) : null}
          {data && data.members.length > 0 && filteredMembers.length === 0 ? (
            <div className="text-muted-foreground text-xs">
              {t("fields.zalo_personal.groupMembers.searchEmpty")}
            </div>
          ) : null}

          {filteredMembers.map((member) => (
            <div
              className="flex items-start gap-2 rounded-md border p-2"
              key={member.uid}
            >
              <Avatar className="size-8">
                {member.avatar ? (
                  <AvatarImage alt="" src={member.avatar} />
                ) : null}
                <AvatarFallback>
                  {senderInitials(member.displayName, member.uid)}
                </AvatarFallback>
              </Avatar>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium">
                    {member.displayName}
                  </span>
                  <Badge className="shrink-0" variant="outline">
                    {t(ROLE_KEY_BY_ROLE[member.role])}
                  </Badge>
                </div>
                {member.zaloName && member.zaloName !== member.displayName ? (
                  <span className="truncate text-muted-foreground text-xs">
                    {member.zaloName}
                  </span>
                ) : null}
                <span className="truncate font-mono text-muted-foreground text-xs">
                  {member.uid}
                </span>
              </div>
              <Button
                aria-label={t("fields.zalo_personal.groupMembers.copyUid")}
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
                <CopyIcon className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
