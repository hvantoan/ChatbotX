"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { InputNumberField } from "@inboxos.io/ui/components/form/input-number-field"
import { SwitchField } from "@inboxos.io/ui/components/form/switch-field"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { updateAutoReplyUnrepliedAction } from "@/features/workspaces/actions/update-workspace-action"
import { updateAutoReplyUnrepliedRequest } from "@/features/workspaces/schema/update-workspace-schema"

// The switch and its lookback window are stored on the workspace and shared by
// every channel and every AI agent; this dialog surfaces them from the AI
// Agents list, next to the bot reply delay.
export function AutoReplyUnrepliedDialog({
  workspaceId,
  autoReplyUnrepliedEnabled,
  autoReplyUnrepliedWindowHours,
  open,
  onOpenChange,
  onSuccess,
}: {
  workspaceId: string
  autoReplyUnrepliedEnabled: boolean
  autoReplyUnrepliedWindowHours: number
  open: boolean
  onOpenChange: (val: boolean) => void
  onSuccess?: () => void
}) {
  const t = useTranslations()

  const { form, handleSubmitWithAction } = useHookFormAction(
    updateAutoReplyUnrepliedAction.bind(null, workspaceId),
    zodResolver(updateAutoReplyUnrepliedRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.autoReplyUnrepliedEnabled.label"),
            }),
          )

          onOpenChange(false)
          onSuccess?.()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        // `values` (not defaultValues): the dialog stays mounted between opens,
        // so the fields must re-sync after a save refreshes the workspace.
        values: {
          autoReplyUnrepliedEnabled,
          autoReplyUnrepliedWindowHours,
        },
      },
      errorMapProps: {},
    },
  )

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("fields.autoReplyUnrepliedEnabled.label")}
          </DialogTitle>
          <DialogDescription>
            {t("fields.autoReplyUnrepliedEnabled.dialogDescription")}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form className="space-y-4" onSubmit={handleSubmitWithAction}>
            <SwitchField
              description={t("fields.autoReplyUnrepliedEnabled.description")}
              label={t("fields.autoReplyUnrepliedEnabled.label")}
              name="autoReplyUnrepliedEnabled"
            />

            <InputNumberField
              description={t(
                "fields.autoReplyUnrepliedWindowHours.description",
              )}
              label={t("fields.autoReplyUnrepliedWindowHours.label")}
              max={168}
              min={1}
              name="autoReplyUnrepliedWindowHours"
              suffix={t("fields.autoReplyUnrepliedWindowHours.suffix")}
            />

            <DialogFooter className="mt-4 justify-end gap-2 sm:gap-2">
              <Button
                onClick={() => onOpenChange(false)}
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon aria-hidden className="animate-spin" />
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
