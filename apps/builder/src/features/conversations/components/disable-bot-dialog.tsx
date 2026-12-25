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
import { disableBotAction } from "../actions/disable-bot.action"

type DisableBotDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function DisableBotDialog({
  trigger,
  ids,
  onSuccess,
}: DisableBotDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()

  const { executeAsync, isPending } = useAction(
    disableBotAction.bind(null, workspaceId),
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
          feature: t("fields.conversation.label"),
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

      <DialogContent className={"max-h-screen max-w-lg overflow-y-scroll"}>
        <DialogHeader>
          <DialogTitle>
            {t("messages.disableFeature", {
              feature: t("fields.conversation.label"),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("messages.disableFeatureDescription", {
              feature: t("fields.conversation.label"),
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
