"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { ComboboxField } from "@inboxos.io/ui/components/form/combobox-field"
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
import { useCustomFieldSelectOptions } from "@/features/custom-fields/provider/custom-field-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { deleteContactCustomFieldAction } from "../actions/delete-contact-custom-field.action"
import { deleteContactCustomFieldsRequest } from "../schema/contact-custom-field"

type ClearContactCustomFieldDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function ClearContactCustomFieldDialog({
  trigger,
  ids,
  onSuccess,
}: ClearContactCustomFieldDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const customFieldSelectOptions = useCustomFieldSelectOptions({})

  const workspaceId = useWorkspaceId()

  const { form, action, resetFormAndAction } = useHookFormAction(
    deleteContactCustomFieldAction.bind(null, workspaceId),
    zodResolver(deleteContactCustomFieldsRequest),
    {
      formProps: {
        mode: "onChange",
        defaultValues: {
          ids,
          customFieldId: "",
        },
      },
      errorMapProps: {},
    },
  )

  const handleSubmit = form.handleSubmit(async (values) => {
    const outcome = await runChunks(
      values.ids,
      200,
      (contactIds) => action.executeAsync({ ...values, ids: contactIds }),
      t("messages.unknownError"),
    )

    if (!outcome.ok) {
      if (outcome.processed > 0) {
        resetFormAndAction()
        setOpen(false)
        onSuccess?.()
      }
      toast.error(outcome.message)
      return
    }

    toast.success(
      t("messages.updatedSuccess", {
        feature: t("fields.customField.label"),
      }),
    )
    resetFormAndAction()
    setOpen(false)
    onSuccess?.()
  })

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={trigger} />

      <DialogContent className={"max-h-screen max-w-md"}>
        <DialogHeader>
          <DialogTitle>{t("actions.clearCustomField")}</DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-col space-y-4" onSubmit={handleSubmit}>
            <ComboboxField
              emptyText={t("actions.noRecordFound")}
              label={t("fields.customField.label")}
              name="customFieldId"
              options={customFieldSelectOptions}
              placeholder={t("actions.pleaseSelect")}
              required
            />

            <DialogFooter>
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
