"use client"

import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@inboxos.io/ui/components/ui/command"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { Label } from "@inboxos.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@inboxos.io/ui/components/ui/popover"
import { Textarea } from "@inboxos.io/ui/components/ui/textarea"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  CheckIcon,
  ChevronsUpDownIcon,
  Loader2Icon,
  RefreshCwIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"

export type AiStyleInboxOption = {
  id: string
  name: string
  channelType: string
}

const RANGE_OPTIONS = [30, 60, 90] as const

/** Bảng điều khiển học phong cách tăng trưởng L1/L2 theo từng kênh (`inboxId`). */
export function AiStyleDashboard({
  workspaceId,
  inboxes,
}: {
  workspaceId: string
  inboxes: AiStyleInboxOption[]
}) {
  const t = useTranslations("aiStyle")
  const queryClient = useQueryClient()
  const [selectedInboxId, setSelectedInboxId] = useState<string | null>(
    inboxes[0]?.id ?? null,
  )
  const [inboxOpen, setInboxOpen] = useState(false)
  const [rangeDays, setRangeDays] = useState<(typeof RANGE_OPTIONS)[number]>(60)

  const [toneSummary, setToneSummary] = useState("")
  const [preferredPhrases, setPreferredPhrases] = useState("")
  const [avoidPhrases, setAvoidPhrases] = useState("")
  const [replyFlowRule, setReplyFlowRule] = useState("")

  const profilesQuery = useQuery(
    orpc.aiStyleAPIs.listProfiles.queryOptions({
      input: {
        workspaceId,
        inboxId: selectedInboxId ?? undefined,
        limit: 20,
      },
      enabled: Boolean(selectedInboxId),
      retry: false,
    }),
  )

  const memoriesQuery = useQuery(
    orpc.aiStyleAPIs.listMemories.queryOptions({
      input: {
        workspaceId,
        inboxId: selectedInboxId ?? undefined,
        status: "active",
        limit: 60,
      },
      enabled: Boolean(selectedInboxId),
      retry: false,
    }),
  )

  const statsQuery = useQuery(
    orpc.aiStyleAPIs.getStats.queryOptions({
      input: {
        workspaceId,
        inboxId: selectedInboxId ?? undefined,
        rangeDays: 30,
      },
      enabled: Boolean(selectedInboxId),
      retry: false,
    }),
  )

  const profiles = profilesQuery.data?.data ?? []
  const activeProfile =
    profiles.find((p) => p.status === "active") ?? profiles[0] ?? null
  const memories = memoriesQuery.data?.data ?? []
  const stats = statsQuery.data

  useEffect(() => {
    if (!activeProfile) {
      setToneSummary("")
      setPreferredPhrases("")
      setAvoidPhrases("")
      setReplyFlowRule("")
      return
    }
    setToneSummary(activeProfile.rules.toneSummary)
    setPreferredPhrases(activeProfile.rules.preferredPhrases.join(", "))
    setAvoidPhrases(activeProfile.rules.avoidPhrases.join(", "))
    setReplyFlowRule(activeProfile.rules.replyFlowRule)
  }, [activeProfile?.id, activeProfile])

  const invalidateStyle = () =>
    queryClient.invalidateQueries({ queryKey: orpc.aiStyleAPIs.key() })

  const scanMutation = useMutation({
    mutationFn: () => {
      if (!selectedInboxId) {
        throw new Error(t("errors.noInbox"))
      }
      return client.aiStyleAPIs.triggerScan({
        workspaceId,
        inboxId: selectedInboxId,
        rangeDays,
      })
    },
    onSuccess: () => {
      toast.success(t("scan.queued"))
      return invalidateStyle()
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("errors.scanFailed"))
    },
  })

  const saveRulesMutation = useMutation({
    mutationFn: () => {
      if (!activeProfile) {
        throw new Error(t("errors.noProfile"))
      }
      return client.aiStyleAPIs.updateRules({
        workspaceId,
        profileId: activeProfile.id,
        activate: true,
        rules: {
          toneSummary: toneSummary.trim(),
          preferredPhrases: preferredPhrases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          avoidPhrases: avoidPhrases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          replyFlowRule: replyFlowRule.trim(),
        },
      })
    },
    onSuccess: () => {
      toast.success(t("rules.saved"))
      return invalidateStyle()
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"))
    },
  })

  const activateMutation = useMutation({
    mutationFn: (profileId: string) =>
      client.aiStyleAPIs.activateProfile({ workspaceId, profileId }),
    onSuccess: () => {
      toast.success(t("versions.activated"))
      return invalidateStyle()
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("errors.saveFailed"))
    },
  })

  const deleteMemoryMutation = useMutation({
    mutationFn: (memoryId: string) =>
      client.aiStyleAPIs.deleteMemory({ workspaceId, memoryId }),
    onSuccess: () => {
      toast.success(t("memories.deleted"))
      return invalidateStyle()
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t("errors.deleteFailed"))
    },
  })

  const selectedInbox = inboxes.find((i) => i.id === selectedInboxId) ?? null
  const queryError =
    profilesQuery.error ?? memoriesQuery.error ?? statsQuery.error

  if (queryError) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
        <p className="font-medium text-destructive text-sm">
          {queryError instanceof Error
            ? queryError.message
            : t("errors.saveFailed")}
        </p>
      </div>
    )
  }

  if (inboxes.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card p-8 text-center">
        <SparklesIcon className="mx-auto size-8 text-muted-foreground" />
        <p className="mt-3 font-medium text-sm">{t("empty.title")}</p>
        <p className="mt-1 text-muted-foreground text-xs">
          {t("empty.description")}
        </p>
      </div>
    )
  }

  const statusLabels: Record<"draft" | "active" | "archived", string> = {
    draft: t("status.draft"),
    active: t("status.active"),
    archived: t("status.archived"),
  }
  const statusLabel = (status: "draft" | "active" | "archived") =>
    statusLabels[status]

  const memorySourceLabels: Record<
    "history" | "used_draft" | "edited_draft" | "manual",
    string
  > = {
    history: t("memories.source.history"),
    used_draft: t("memories.source.used_draft"),
    edited_draft: t("memories.source.edited_draft"),
    manual: t("memories.source.manual"),
  }
  const memorySourceLabel = (
    source: "history" | "used_draft" | "edited_draft" | "manual",
  ) => memorySourceLabels[source]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-base">{t("header.title")}</h2>
            {activeProfile ? (
              <Badge className="bg-success/10 text-success" variant="secondary">
                v{activeProfile.version} · {statusLabel(activeProfile.status)}
              </Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground text-xs">
            {t("header.description")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Popover onOpenChange={setInboxOpen} open={inboxOpen}>
            <PopoverTrigger
              render={
                <Button
                  className="w-56 justify-between"
                  type="button"
                  variant="outline"
                />
              }
            >
              <span className="truncate">
                {selectedInbox
                  ? `${selectedInbox.name} (${selectedInbox.channelType})`
                  : t("scan.selectInbox")}
              </span>
              <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
            </PopoverTrigger>
            <PopoverContent className="w-64 p-0">
              <Command>
                <CommandInput placeholder={t("scan.searchInbox")} />
                <CommandList>
                  <CommandEmpty>{t("scan.noInboxFound")}</CommandEmpty>
                  <CommandGroup>
                    {inboxes.map((inbox) => (
                      <CommandItem
                        key={inbox.id}
                        onSelect={() => {
                          setSelectedInboxId(inbox.id)
                          setInboxOpen(false)
                        }}
                        value={`${inbox.name} ${inbox.channelType}`}
                      >
                        <CheckIcon
                          className={cn(
                            "mr-2 size-4",
                            selectedInboxId === inbox.id
                              ? "opacity-100"
                              : "opacity-0",
                          )}
                        />
                        <span className="truncate">{inbox.name}</span>
                        <span className="ml-auto text-muted-foreground text-xs">
                          {inbox.channelType}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          <div className="flex items-center rounded-md border border-border p-0.5">
            {RANGE_OPTIONS.map((days) => (
              <Button
                key={days}
                onClick={() => setRangeDays(days)}
                size="sm"
                type="button"
                variant={rangeDays === days ? "secondary" : "ghost"}
              >
                {t("scan.days", { days })}
              </Button>
            ))}
          </div>

          <Button
            disabled={!selectedInboxId || scanMutation.isPending}
            onClick={() => scanMutation.mutate()}
            type="button"
          >
            {scanMutation.isPending ? (
              <Loader2Icon className="mr-1.5 size-4 animate-spin" />
            ) : (
              <RefreshCwIcon className="mr-1.5 size-4" />
            )}
            {t("scan.button")}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-muted-foreground text-xs">
            {t("metrics.approvalRate")}
          </p>
          <p className="mt-1 font-semibold text-xl tabular-nums">
            {stats ? `${stats.approvalRate}%` : "—"}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            {stats
              ? t("metrics.approvalDetail", {
                  used: stats.used,
                  edited: stats.edited,
                })
              : t("metrics.noData")}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-muted-foreground text-xs">
            {t("metrics.avgChars")}
          </p>
          <p className="mt-1 font-semibold text-xl tabular-nums">
            {activeProfile ? `${activeProfile.metrics.avgCharsPerBubble}` : "—"}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            {t("metrics.avgCharsHint")}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-muted-foreground text-xs">
            {t("metrics.bubblesPerTurn")}
          </p>
          <p className="mt-1 font-semibold text-xl tabular-nums">
            {activeProfile ? activeProfile.metrics.avgBubblesPerTurn : "—"}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            {t("metrics.bubblesHint")}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-muted-foreground text-xs">
            {t("metrics.pronouns")}
          </p>
          <p className="mt-1 font-semibold text-base">
            {activeProfile
              ? `${activeProfile.metrics.pronounPair.self} — ${activeProfile.metrics.pronounPair.customer}`
              : "—"}
          </p>
          <p className="mt-1 text-muted-foreground text-xs">
            {activeProfile
              ? `${Math.round(activeProfile.metrics.emojiRate * 100)}% emoji`
              : t("metrics.noData")}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-sm">{t("rules.title")}</h3>
              <p className="text-muted-foreground text-xs">
                {t("rules.description")}
              </p>
            </div>
            <Button
              disabled={!activeProfile || saveRulesMutation.isPending}
              onClick={() => saveRulesMutation.mutate()}
              size="sm"
              type="button"
              variant="outline"
            >
              {saveRulesMutation.isPending ? (
                <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />
              ) : null}
              {t("rules.saveButton")}
            </Button>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="style-tone">{t("rules.toneLabel")}</Label>
              <Textarea
                id="style-tone"
                onChange={(e) => setToneSummary(e.target.value)}
                rows={2}
                value={toneSummary}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="style-preferred">
                {t("rules.preferredLabel")}
              </Label>
              <Input
                id="style-preferred"
                onChange={(e) => setPreferredPhrases(e.target.value)}
                value={preferredPhrases}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="style-flow">{t("rules.flowLabel")}</Label>
              <Textarea
                id="style-flow"
                onChange={(e) => setReplyFlowRule(e.target.value)}
                rows={2}
                value={replyFlowRule}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="style-avoid">{t("rules.avoidLabel")}</Label>
              <Input
                id="style-avoid"
                onChange={(e) => setAvoidPhrases(e.target.value)}
                value={avoidPhrases}
              />
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-border bg-card p-4 lg:col-span-5">
          <div>
            <h3 className="font-semibold text-sm">{t("versions.title")}</h3>
            <p className="text-muted-foreground text-xs">
              {t("versions.description")}
            </p>
          </div>
          {profiles.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              {t("versions.empty")}
            </p>
          ) : (
            <div className="space-y-2">
              {profiles.slice(0, 6).map((profile) => (
                <div
                  className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-xs"
                  key={profile.id}
                >
                  <div className="min-w-0">
                    <p className="font-medium">
                      v{profile.version} · {statusLabel(profile.status)}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {t("versions.scannedTurns", {
                        count: profile.sourceStats.scannedTurns,
                      })}
                    </p>
                  </div>
                  {profile.status === "active" ? null : (
                    <Button
                      disabled={activateMutation.isPending}
                      onClick={() => activateMutation.mutate(profile.id)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {t("versions.activate")}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-sm">{t("memories.title")}</h3>
            <p className="text-muted-foreground text-xs">
              {t("memories.description")}
            </p>
          </div>
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("memories.count", { count: memories.length })}
          </span>
        </div>

        {memories.length === 0 ? (
          <p className="rounded-lg border border-border border-dashed p-6 text-center text-muted-foreground text-xs">
            {t("memories.empty")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {memories.map((entry) => (
              <div
                className="flex flex-col justify-between gap-2 rounded-lg border border-border p-3 text-xs"
                key={entry.id}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="secondary">
                      {memorySourceLabel(entry.source)}
                    </Badge>
                    <Button
                      aria-label={t("memories.delete")}
                      disabled={deleteMemoryMutation.isPending}
                      onClick={() => deleteMemoryMutation.mutate(entry.id)}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                  <p className="line-clamp-2 text-muted-foreground">
                    {entry.customerText}
                  </p>
                  <div className="space-y-1">
                    {entry.replyBubbles.slice(0, 3).map((bubble) => (
                      <p
                        className="rounded-md bg-muted/60 px-2 py-1"
                        key={`${entry.id}-${bubble}`}
                      >
                        {bubble}
                      </p>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between border-border border-t pt-2 text-muted-foreground tabular-nums">
                  <span>{Math.round(entry.confidence * 100)}%</span>
                  <span>{t("memories.hits", { count: entry.hitCount })}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
