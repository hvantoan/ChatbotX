"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inboxos.io/ui/components/ui/dialog"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactElement, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { enableBotAction } from "../actions/enable-bot.action"

type EnableBotDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function EnableBotDialog({
  trigger,
  ids,
  onSuccess,
}: EnableBotDialogProps) {
  const [open, setOpen] = useState(false)

  const workspaceId = useWorkspaceId()

  const t = useTranslations()
  const { executeAsync, isPending } = useAction(
    enableBotAction.bind(null, workspaceId),
  )
  const [busy, setBusy] = useState(false)
  const pending = isPending || busy

  const handleConfirm = async () => {
    setBusy(true)
    try {
      const outcome = await runChunks(
        ids,
        200,
        (chunk) => executeAsync({ ids: chunk }),
        t("messages.unknownError"),
      )

      if (!outcome.ok) {
        if (outcome.processed > 0) {
          setOpen(false)
          onSuccess?.()
        }
        toast.error(outcome.message)
        return
      }

      toast.success(
        t("messages.updatedSuccess", {
          feature: t("fields.workspace.label"),
        }),
      )
      setOpen(false)
      onSuccess?.()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={trigger} />

      <DialogContent className={"max-h-screen max-w-md overflow-y-scroll"}>
        <DialogHeader>
          <DialogTitle>
            {t("messages.enableFeature", {
              feature: t("fields.bot.label"),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("messages.enableFeatureDescription", {
              feature: t("fields.bot.label"),
            })}
          </DialogDescription>
        </DialogHeader>

        <DialogFooter>
          <DialogClose
            render={
              <Button size="sm" variant="ghost">
                {t("actions.cancel")}
              </Button>
            }
          />

          <Button disabled={pending} onClick={handleConfirm} size="sm">
            {pending && <Loader2Icon className="animate-spin" />}
            {t("actions.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
