"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { SwitchField } from "@inboxos.io/ui/components/form/switch-field"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@inboxos.io/ui/components/ui/dialog"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { Label } from "@inboxos.io/ui/components/ui/label"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { toast } from "sonner"
import { isCommunity } from "@/env"
import { useInvalidateUsers } from "@/features/users/provider/user-hook"
import { updateWorkspaceMemberAction } from "../actions/update-workspace-member.action"
import { getSuperAdminPermissions } from "../helpers"
import { useWorkspaceMemberPermissionsCoupling } from "../hooks/use-permissions-coupling"
import { updateWorkspaceMemberRequest } from "../schema/mutation"
import type { WorkspaceMemberResource } from "../schema/resource"

export function UpdateWorkspaceMemberDialog({
  workspaceMember,
  open,
  onOpenChange,
}: {
  workspaceMember: WorkspaceMemberResource | null
  open: boolean
  onOpenChange: (val: boolean) => void
}) {
  const t = useTranslations()
  const router = useRouter()
  const invalidateUsers = useInvalidateUsers()

  const onCancel = () => {
    onOpenChange(false)
  }

  const onSuccess = () => {
    onOpenChange(false)
    invalidateUsers()
    router.refresh()
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {/*
        Same shell as the invite dialog: capped at the viewport (minus the
        1rem gutter each side) and laid out as a flex column. The form owns the
        only scroll region, so the Hủy/Xác nhận footer stays visible on a short
        screen instead of sitting at a fixed 18.75rem offset.
      */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            {t("messages.editFeature", {
              feature: t("fields.workspaceMember.label"),
            })}
          </DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <UpdateWorkspaceMemberForm
          cancelHandler={onCancel}
          submitHandler={onSuccess}
          workspaceMember={workspaceMember}
        />
      </DialogContent>
    </Dialog>
  )
}

export function UpdateWorkspaceMemberForm({
  workspaceMember,
  cancelHandler,
  submitHandler,
  className,
}: {
  workspaceMember: WorkspaceMemberResource | null
  cancelHandler?: () => void
  submitHandler?: () => void
  className?: string
}) {
  const t = useTranslations()

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      updateWorkspaceMemberAction.bind(
        null,
        workspaceMember?.workspaceId ?? "",
        workspaceMember?.id ?? "",
      ),
      zodResolver(updateWorkspaceMemberRequest),
      {
        actionProps: {
          onSuccess: ({ data }) => {
            resetFormAndAction()
            toast.success(
              t("messages.updatedSuccess", {
                feature: t("fields.workspaceMember.label"),
              }),
            )
            if (data?.revokeWarning) {
              toast.warning(t("messages.realtimeRevokeWarning"))
            }
            submitHandler?.()
          },
          onError: ({ error }) => {
            if (error.serverError) {
              toast.error(error.serverError)
            }
          },
        },
        formProps: {
          mode: "onChange",
          defaultValues: {
            permissions: getSuperAdminPermissions(),
            notificationTypes: {
              notifyAdmin: false,
              newMessageToHuman: false,
              newOrder: false,
            },
            notificationChannels: {
              messenger: false,
              email: false,
              browser: false,
              telegram: false,
            },
          },
        },
      },
    )

  const { reset } = form
  const { isSuperAdmin, contactsEnabled } =
    useWorkspaceMemberPermissionsCoupling(form)

  useEffect(() => {
    if (workspaceMember) {
      reset({
        permissions: workspaceMember.permissions,
        // notificationTypes: workspaceMember.notificationTypes,
        // notificationChannels: workspaceMember.notificationChannels,
      })
    }
  }, [workspaceMember, reset])

  return (
    <Form {...form}>
      <form
        className={cn("flex min-h-0 flex-1 flex-col gap-6", className)}
        onSubmit={handleSubmitWithAction}
      >
        {/*
          `py-2` is not decoration: the Switch primitive draws an 8px
          hit-area pseudo-element above and below itself, and an absolutely
          positioned child still counts as scrollable overflow. Without the
          padding the last switch produced a stray 7px scrollbar.
        */}
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain py-2">
          <div className="flex flex-col gap-4">
            <Label>{t("fields.permissions.label")}</Label>
            <div className="flex flex-col gap-4">
              <SwitchField
                disabled={isCommunity()}
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.permissions.superAdmin")}
                name="permissions.superAdmin"
                required
              />
              {!isSuperAdmin && (
                <>
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.analytics")}
                    name="permissions.analytics"
                    required
                  />
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.flows")}
                    name="permissions.flows"
                    required
                  />
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.contacts")}
                    name="permissions.contacts"
                    required
                  />
                  {!contactsEnabled && (
                    <SwitchField
                      formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                      label={t("fields.permissions.onlyAssignedContacts")}
                      name="permissions.onlyAssignedContacts"
                      required
                    />
                  )}
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.emailAndPhone")}
                    name="permissions.emailAndPhone"
                    required
                  />
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.broadcast")}
                    name="permissions.broadcast"
                    required
                  />
                  <SwitchField
                    formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                    label={t("fields.permissions.ecommerce")}
                    name="permissions.ecommerce"
                    required
                  />
                </>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <Label>{t("fields.notificationType.label")}</Label>
            <div className="flex flex-col gap-4">
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationType.notifyAdmin")}
                name="notificationTypes.notifyAdmin"
                required
              />
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationType.newMessageToHuman")}
                name="notificationTypes.newMessageToHuman"
                required
              />
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationType.newOrder")}
                name="notificationTypes.newOrder"
                required
              />
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <Label>{t("fields.notificationChannel.label")}</Label>
            <div className="flex flex-col gap-4">
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationChannel.messenger")}
                name="notificationChannels.messenger"
                required
              />
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationChannel.email")}
                name="notificationChannels.email"
                required
              />
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationChannel.telegram")}
                name="notificationChannels.telegram"
                required
              />
              <SwitchField
                formItemClassName="flex flex-row-reverse items-center justify-end gap-2"
                label={t("fields.notificationChannel.browser")}
                name="notificationChannels.browser"
                required
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button
            onAbort={() => cancelHandler?.()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("actions.cancel")}
          </Button>
          <Button
            disabled={!form.formState.isValid || form.formState.isSubmitting}
            size="sm"
            type="submit"
          >
            {form.formState.isSubmitting && (
              <Loader2Icon className="animate-spin" />
            )}
            {t("actions.confirm")}
          </Button>
        </div>
      </form>
    </Form>
  )
}
