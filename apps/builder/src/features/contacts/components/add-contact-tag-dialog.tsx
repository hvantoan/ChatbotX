"use client"

import { zodResolver } from "@hookform/resolvers/zod"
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
import { TagsInputField } from "@inboxos.io/ui/components/ui/muhammada86/tags-input-field"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactElement, useState } from "react"
import { toast } from "sonner"
import {
  useInvalidateTags,
  useTagOptions,
} from "@/features/tags/provider/tag-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { addContactTagAction } from "../actions/add-contact-tag.action"
import { addContactTagRequest } from "../schema/contact-tag"

type AddContactTagDialogProps = {
  trigger: ReactElement
  ids: string[]
  onSuccess?: () => void
}

export default function AddContactTagDialog({
  trigger,
  ids,
  onSuccess,
}: AddContactTagDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()

  const tagOptions = useTagOptions()
  const invalidateTags = useInvalidateTags()

  const { form, action, resetFormAndAction } = useHookFormAction(
    addContactTagAction.bind(null, workspaceId),
    zodResolver(addContactTagRequest),
    {
      formProps: {
        mode: "onChange",
        defaultValues: {
          ids,
          tags: [],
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
        invalidateTags()
        setOpen(false)
        resetFormAndAction()
        onSuccess?.()
      }
      toast.error(outcome.message)
      return
    }

    toast.success(
      t("messages.updatedSuccess", {
        feature: t("fields.contact.label"),
      }),
    )
    invalidateTags()
    setOpen(false)
    resetFormAndAction()
    onSuccess?.()
  })

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={trigger} />

      <DialogContent className={"flex max-h-screen max-w-xl flex-col"}>
        <DialogHeader>
          <DialogTitle>
            {t("messages.addFeature", { feature: t("fields.tag.label") })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form
            className="flex flex-1 flex-col space-y-4"
            onSubmit={handleSubmit}
          >
            <TagsInputField
              addAnotherPlaceholder={t("actions.addAnother")}
              label={t("fields.tag.label")}
              name="tags"
              placeholder={t("actions.enterFieldAndPressEnter", {
                field: t("fields.tag.label").toLowerCase(),
              })}
              suggestions={tagOptions}
            />

            <DialogFooter>
              <DialogClose
                render={
                  <Button size="sm" variant="ghost">
                    {t("actions.cancel")}
                  </Button>
                }
              />

              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                size="sm"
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
