"use client"

import type { ChannelType } from "@inboxos.io/database/partials"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@inboxos.io/ui/components/ui/table"
import { useQueries } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import { useInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import { countOverrides } from "../lib/settings"
import { AiPauseChannelSettingsEditor } from "./ai-pause-channel-settings-editor"

/** "Follows the workspace rules", or how many values the channel overrides. */
function AiPauseChannelRuleSummary({ count }: { count: number | undefined }) {
  const t = useTranslations("aiPause.settings")
  if (count === undefined) {
    return (
      <Loader2Icon
        aria-hidden
        className="size-4 animate-spin text-muted-foreground"
      />
    )
  }
  if (count === 0) {
    return (
      <span className="text-muted-foreground text-sm">
        {t("channel.followsWorkspace")}
      </span>
    )
  }
  return (
    <Badge className="border-transparent bg-info/10 text-info">
      {t("channel.overrideCount", { count })}
    </Badge>
  )
}

type AiPauseChannelsTableProps = {
  workspaceId: string
  /** Owner/admin without a support session: everyone else sees it read-only. */
  canEdit: boolean
}

/**
 * Every channel on one list, with whether it follows the workspace rules or
 * has its own values, so an admin sees the whole picture without opening each
 * channel. "Customize" opens that channel's editor in a dialog.
 */
export function AiPauseChannelsTable({
  workspaceId,
  canEdit,
}: AiPauseChannelsTableProps) {
  const t = useTranslations("aiPause.settings")
  const [editingInboxId, setEditingInboxId] = useState<string | null>(null)

  const inboxesQuery = useInboxes(workspaceId, { enabled: canEdit })
  const inboxes = inboxesQuery.data ?? []

  // One small read per channel: a workspace has a handful of channels, and the
  // per-channel procedure is the one the editor already uses and caches.
  const overrideCounts = useQueries({
    queries: inboxes.map((inbox) =>
      orpc.aiPauseAPIs.getChannelSettings.queryOptions({
        input: { workspaceId, inboxId: inbox.id },
        enabled: canEdit,
        retry: false,
        select: (response) => countOverrides(response.overrides),
      }),
    ),
  })

  const editingInbox = inboxes.find((inbox) => inbox.id === editingInboxId)

  return (
    <section
      aria-labelledby="ai-pause-channels-title"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base" id="ai-pause-channels-title">
          {t("channel.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("channel.description")}
        </p>
      </div>

      {inboxesQuery.isSuccess && inboxes.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-muted-foreground text-sm">
          {t("channel.picker.noChannels")}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="px-6">
                  {t("channel.table.channel")}
                </TableHead>
                <TableHead className="px-6">
                  {t("channel.table.rules")}
                </TableHead>
                <TableHead className="px-6 text-end">
                  <span className="sr-only">{t("channel.table.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inboxesQuery.isLoading && (
                <TableRow>
                  <TableCell className="px-6 py-4" colSpan={3}>
                    <span className="flex items-center gap-2 text-muted-foreground text-sm">
                      <Loader2Icon
                        aria-hidden
                        className="size-4 animate-spin"
                      />
                      {t("channel.loading")}
                    </span>
                  </TableCell>
                </TableRow>
              )}
              {inboxes.map((inbox, index) => {
                const count = overrideCounts[index]?.data
                return (
                  <TableRow key={inbox.id}>
                    <TableCell className="px-6 py-4">
                      <span className="flex items-center gap-3 font-medium">
                        <InboxIcon
                          channel={inbox.channel as ChannelType}
                          showLabel={false}
                          size="small"
                        />
                        {inbox.name}
                      </span>
                    </TableCell>
                    <TableCell className="px-6 py-4">
                      <AiPauseChannelRuleSummary count={count} />
                    </TableCell>
                    <TableCell className="px-6 py-4 text-end">
                      <Button
                        disabled={!canEdit}
                        onClick={() => setEditingInboxId(inbox.id)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t("channel.customize")}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setEditingInboxId(null)
          }
        }}
        open={Boolean(editingInbox)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t("channel.dialogTitle", { name: editingInbox?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("channel.description")}</DialogDescription>
          </DialogHeader>
          {editingInbox && (
            <AiPauseChannelSettingsEditor
              canEdit={canEdit}
              inboxId={editingInbox.id}
              key={editingInbox.id}
              onSaved={() => setEditingInboxId(null)}
              workspaceId={workspaceId}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}
