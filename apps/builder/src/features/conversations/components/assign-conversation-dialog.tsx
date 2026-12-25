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
import { type ReactElement, useCallback, useMemo, useState } from "react"
import { toast } from "sonner"
import { useContactAssigneeOptions } from "@/features/users/provider/user-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { runChunks } from "@/lib/chunk-ids"
import { assignConversationAction } from "../actions/assign-conversation.action"
import { assignConversationSchema } from "../schema/action"

export type ConversationAssignee = {
  id: string | null
  name: string | null
}

type AssignConversationDialogProps = {
  trigger: ReactElement
  assignedId?: string | null
  contactIds: string[]
  showRemove?: boolean
  onSuccess?: (assignee: ConversationAssignee) => void
}

export default function AssignConversationDialog({
  trigger,
  assignedId,
  contactIds,
  showRemove,
  onSuccess,
}: AssignConversationDialogProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const workspaceId = useWorkspaceId()

  const contactAssigneeOptions = useContactAssigneeOptions({ enabled: open })

  const defaultValues = useMemo(
    () => ({
      contactIds,
      assignedId,
    }),
    [contactIds, assignedId],
  )

  const getSelectedAssignee = (): ConversationAssignee => {
    const id = form.getValues("assignedId")
    if (!id) {
      return { id: null, name: null }
    }

    const selectedOption = contactAssigneeOptions
      .flatMap((option) => option.children ?? [option])
      .find((option) => option.value === id)

    return { id, name: selectedOption?.label ?? null }
  }

  const { form, action, resetFormAndAction } = useHookFormAction(
    assignConversationAction.bind(null, workspaceId),
    zodResolver(assignConversationSchema),
    {
      formProps: {
        mode: "onChange",
        defaultValues,
      },
    },
  )

  const { isValid, isSubmitting } = form.formState

  const handleSubmit = form.handleSubmit(async (values) => {
    const outcome = await runChunks(
      values.contactIds,
      200,
      (contactIds) => action.executeAsync({ ...values, contactIds }),
      t("messages.unknownError"),
    )

    if (!outcome.ok) {
      if (outcome.processed > 0) {
        onSuccess?.(getSelectedAssignee())
        resetFormAndAction()
        setOpen(false)
      }
      toast.error(outcome.message)
      return
    }

    toast.success(
      t("messages.updatedSuccess", {
        feature: t("fields.conversation.label"),
      }),
    )
    onSuccess?.(getSelectedAssignee())
    resetFormAndAction()
    setOpen(false)
  })

  const handleOpenChange = useCallback(
    (newOpen: boolean) => {
      setOpen(newOpen)
      form.reset(defaultValues)
    },
    [defaultValues, form],
  )

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogTrigger nativeButton={false} render={trigger} />

      <DialogContent className="max-h-screen max-w-md">
        <DialogHeader>
          <DialogTitle>{t("actions.assignConversation")}</DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form className="flex flex-col gap-6" onSubmit={handleSubmit}>
            <ComboboxField
              emptyText={t("actions.noRecordFound")}
              label={t("fields.assignedId.label")}
              name="assignedId"
              options={contactAssigneeOptions}
              placeholder={t("actions.pleaseSelect")}
              required
            />

            <DialogFooter>
              <div className="flex w-full items-center gap-4">
                <div className="flex-1">
                  {showRemove && (
                    <Button
                      disabled={
                        !isValid ||
                        isSubmitting ||
                        !form.getValues("assignedId")
                      }
                      onClick={async () => {
                        form.setValue("assignedId", null)
                        await handleSubmit()
                      }}
                      size="sm"
                      type="button"
                      variant="destructive"
                    >
                      {isSubmitting && (
                        <Loader2Icon className="me-2 h-4 w-4 animate-spin" />
                      )}
                      {t("actions.removeAssignee")}
                    </Button>
                  )}
                </div>
                <DialogClose
                  render={
                    <Button size="sm" type="button" variant="ghost">
                      {t("actions.cancel")}
                    </Button>
                  }
                />

                <Button
                  disabled={!isValid || isSubmitting}
                  size="sm"
                  type="submit"
                >
                  {isSubmitting && (
                    <Loader2Icon className="me-2 h-4 w-4 animate-spin" />
                  )}
                  {t("actions.confirm")}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
