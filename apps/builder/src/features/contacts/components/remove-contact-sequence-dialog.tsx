"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { SelectTagsInputField } from "@inboxos.io/ui/components/form/select-tags-input-field"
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
import { Form } from "@inboxos.io/ui/components/ui/form"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactElement, useState } from "react"
import { toast } from "sonner"
import { useSequenceOptions } from "@/features/sequences/provider/sequence-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { removeContactSequenceAction } from "../actions/remove-contact-sequence.action"
import { removeContactSequenceRequest } from "../schema/contact-sequence"

type RemoveContactSequenceDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function RemoveContactSequenceDialog({
  trigger,
  ids,
  onSuccess,
}: RemoveContactSequenceDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()

  const sequenceOptions = useSequenceOptions()
  const sequenceSelectOptions = sequenceOptions.map((sequence) => ({
    label: sequence.name,
    value: sequence.id,
  }))

  const { form, action, resetFormAndAction } = useHookFormAction(
    removeContactSequenceAction.bind(null, workspaceId),
    zodResolver(removeContactSequenceRequest),
    {
      formProps: {
        mode: "onChange",
        defaultValues: {
          ids,
          sequences: [],
        },
      },
      errorMapProps: {},
    },
  )

  const handleSubmit = form.handleSubmit(async (values) => {
    const outcome = await runChunks(
      values.ids,
      1000,
      (contactIds) => action.executeAsync({ ...values, ids: contactIds }),
      t("messages.unknownError"),
    )

    if (!outcome.ok) {
      if (outcome.processed > 0) {
        setOpen(false)
        resetFormAndAction()
        onSuccess?.()
      }
      toast.error(outcome.message)
      return
    }

    toast.success(
      t("messages.updatedSuccess", {
        feature: t("fields.sequences.label"),
      }),
    )
    setOpen(false)
    resetFormAndAction()
    onSuccess?.()
  })

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={trigger} />

      <DialogContent className={"flex h-96 max-h-screen max-w-xl flex-col"}>
        <DialogHeader>
          <DialogTitle>{t("actions.removeSequence")}</DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-1 flex-col" onSubmit={handleSubmit}>
            <div className="flex-1 overflow-y-auto">
              <SelectTagsInputField
                name="sequences"
                options={sequenceSelectOptions}
                placeholder={t("fields.search.placeholder")}
              />
            </div>

            <DialogFooter className="mt-4">
              <DialogClose
                render={<Button variant="ghost">{t("actions.cancel")}</Button>}
              />

              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon className="animate-spin" />
                )}
                {t("actions.confirm")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
