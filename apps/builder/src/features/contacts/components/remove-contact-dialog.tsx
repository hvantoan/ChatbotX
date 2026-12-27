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
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactElement, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { deleteContactAction } from "../actions/delete-contact.action"

type DeleteContactDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function DeleteContactDialog({
  trigger,
  ids,
  onSuccess,
}: DeleteContactDialogProps) {
  const t = useTranslations()
  const router = useRouter()

  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()

  const { executeAsync, isPending } = useAction(
    deleteContactAction.bind(null, workspaceId),
  )
  const [busy, setBusy] = useState(false)
  const pending = isPending || busy

  const handleDelete = async () => {
    setBusy(true)
    try {
      const outcome = await runChunks(
        ids,
        100,
        (contactIds) => executeAsync({ ids: contactIds }),
        t("messages.unknownError"),
      )

      if (!outcome.ok) {
        if (outcome.processed > 0) {
          setOpen(false)
          if (onSuccess) {
            onSuccess()
          } else {
            router.refresh()
          }
        }
        toast.error(outcome.message)
        return
      }

      toast.success(
        t("messages.deletedSuccess", {
          feature: t("fields.contact.label"),
        }),
      )
      setOpen(false)
      if (onSuccess) {
        onSuccess()
      } else {
        router.refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger nativeButton={false} render={trigger} />

      <DialogContent className={"max-h-screen max-w-md"}>
        <DialogHeader>
          <DialogTitle>
            {t("messages.deleteFeature", {
              feature: t("fields.contact.label"),
            })}
          </DialogTitle>
          <DialogDescription className="whitespace-pre-wrap text-sm/6">
            {t("messages.deleteConfirmation", {
              feature: t("fields.contact.label"),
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

          <Button
            disabled={pending}
            onClick={handleDelete}
            size="sm"
            type="button"
            variant="destructive"
          >
            {pending && <Loader2Icon className="animate-spin" />}
            {t("actions.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
