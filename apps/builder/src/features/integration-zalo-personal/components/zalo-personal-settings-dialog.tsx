"use client"

import type { ZaloPersonalGroupReplyConfig } from "@inboxos.io/database/schema"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inboxos.io/ui/components/ui/dialog"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { Label } from "@inboxos.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@inboxos.io/ui/components/ui/select"
import { MultiSelect } from "@inboxos.io/ui/components/ui/sersavan/multi-select"
import { useQuery } from "@tanstack/react-query"
import { SettingsIcon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { listZaloPersonalGroupsAction } from "../actions/group-members.action"
import { updateZaloPersonalAction } from "../actions/update.action"
import {
  buildAllowedGroupOptions,
  buildGroupReplyConfigPayload,
  isGroupReplyMode,
  resolveGroupReplyModeLabelKey,
  resolveUnknownGroupIds,
} from "../lib/group-allowlist"

type ZaloPersonalSettingsDialogProps = {
  workspaceId: string
  integrationId: string
  initialName: string
  initialProxyUrl: string | null
  initialGroupReplyConfig: ZaloPersonalGroupReplyConfig | null
}

export function ZaloPersonalSettingsDialog({
  workspaceId,
  integrationId,
  initialName,
  initialProxyUrl,
  initialGroupReplyConfig,
}: ZaloPersonalSettingsDialogProps) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(initialName)
  const [proxyUrl, setProxyUrl] = useState(initialProxyUrl ?? "")
  const [mode, setMode] = useState<ZaloPersonalGroupReplyConfig["mode"]>(() =>
    isGroupReplyMode(initialGroupReplyConfig?.mode)
      ? initialGroupReplyConfig.mode
      : "all",
  )
  const [allowedGroupIds, setAllowedGroupIds] = useState<string[]>(
    initialGroupReplyConfig?.allowedGroupIds ?? [],
  )

  const groupsQuery = useQuery({
    queryKey: ["zalo-personal-groups", workspaceId, integrationId],
    queryFn: async () => {
      const result = await listZaloPersonalGroupsAction(
        workspaceId,
        integrationId,
      )
      if (!result?.data) {
        throw new Error(
          result?.serverError ??
            t("fields.zalo_personal.allowedGroupsLoadError"),
        )
      }
      return result.data
    },
    enabled: open && mode === "allowlist",
  })
  const syncedGroups = groupsQuery.data ?? []
  const groupOptions = useMemo(
    () => buildAllowedGroupOptions(syncedGroups),
    [syncedGroups],
  )
  const unknownGroupIds = useMemo(() => {
    if (!groupsQuery.isSuccess) {
      return []
    }
    return resolveUnknownGroupIds(allowedGroupIds, syncedGroups)
  }, [allowedGroupIds, groupsQuery.isSuccess, syncedGroups])

  const { executeAsync: updateSettings, isPending } = useAction(
    updateZaloPersonalAction.bind(null, workspaceId, integrationId),
    {
      onSuccess: () => {
        router.refresh()
        setOpen(false)
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? "Failed to update settings")
      },
    },
  )

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    updateSettings({
      name: name.trim(),
      proxyUrl: proxyUrl.trim() || null,
      groupReplyConfig: buildGroupReplyConfigPayload(mode, allowedGroupIds),
    })
  }

  const removeAllowedGroup = (groupId: string) => {
    setAllowedGroupIds((current) => current.filter((id) => id !== groupId))
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            <SettingsIcon className="h-4 w-4" />
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("fields.zalo_personal.label")}</DialogTitle>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={handleSave}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="zp-edit-name">
              {t("fields.zalo_personal.accountName")}
            </Label>
            <Input
              id="zp-edit-name"
              onChange={(e) => setName(e.target.value)}
              required
              value={name}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="zp-edit-proxy">
              {t("fields.zalo_personal.proxyUrl")}
            </Label>
            <Input
              id="zp-edit-proxy"
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder={t("fields.zalo_personal.proxyUrlPlaceholder")}
              value={proxyUrl}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>{t("fields.zalo_personal.groupReplyMode")}</Label>
            <Select
              onValueChange={(v) => {
                if (isGroupReplyMode(v)) {
                  setMode(v)
                }
              }}
              value={mode}
            >
              <SelectTrigger>
                <SelectValue>
                  {t(resolveGroupReplyModeLabelKey(mode))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t("fields.zalo_personal.groupReplyModeAll")}
                </SelectItem>
                <SelectItem value="mentions">
                  {t("fields.zalo_personal.groupReplyModeMentions")}
                </SelectItem>
                <SelectItem value="allowlist">
                  {t("fields.zalo_personal.groupReplyModeAllowlist")}
                </SelectItem>
                <SelectItem value="disabled">
                  {t("fields.zalo_personal.groupReplyModeDisabled")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode === "allowlist" ? (
            <div className="flex flex-col gap-1.5">
              <Label>{t("fields.zalo_personal.allowedGroups")}</Label>
              <MultiSelect
                className="min-h-9 w-full justify-between"
                defaultValue={allowedGroupIds}
                disabled={groupsQuery.isPending}
                emptyIndicator={t("fields.zalo_personal.allowedGroupsEmpty")}
                hideSelectAll
                labels={{
                  searchPlaceholder: t("actions.search"),
                  searchAriaLabel: t("actions.search"),
                  empty: t("fields.zalo_personal.allowedGroupsEmpty"),
                  clear: t("actions.clear"),
                  close: t("fields.zalo_personal.close"),
                  optionsAriaLabel: t("fields.zalo_personal.allowedGroups"),
                }}
                maxCount={3}
                onValueChange={setAllowedGroupIds}
                options={groupOptions}
                placeholder={t("fields.zalo_personal.allowedGroupsPlaceholder")}
              />
              {unknownGroupIds.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {unknownGroupIds.map((groupId) => (
                    <Badge
                      className="flex items-center gap-1"
                      key={groupId}
                      variant="outline"
                    >
                      {t("fields.zalo_personal.unknownGroupChip", {
                        id: groupId,
                      })}
                      <button
                        aria-label={t(
                          "fields.zalo_personal.removeAllowedGroup",
                          { id: groupId },
                        )}
                        className="rounded hover:bg-muted"
                        onClick={() => removeAllowedGroup(groupId)}
                        type="button"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              ) : null}
              {groupsQuery.isError ? (
                <p className="text-destructive text-xs">
                  {t("fields.zalo_personal.allowedGroupsLoadError")}
                </p>
              ) : null}
            </div>
          ) : null}

          <Button disabled={isPending} type="submit">
            {t("fields.zalo_personal.saveSettings")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
