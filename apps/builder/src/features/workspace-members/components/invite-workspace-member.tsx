"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { InputField } from "@inboxos.io/ui/components/form/input-field"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@inboxos.io/ui/components/ui/dialog"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { Label } from "@inboxos.io/ui/components/ui/label"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@inboxos.io/ui/components/ui/toggle-group"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { CopyIcon, CrownIcon, Loader2Icon, PlusIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { UpgradePlanButton } from "@/enterprise/features/billing/upgrade-plan-dialog"
import { isCloud } from "@/env"
import { useInvalidateUsers } from "@/features/users/provider/user-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { createWorkspaceMemberAccountAction } from "../actions/create-workspace-member-account.action"
import { inviteWorkspaceMemberAction } from "../actions/invite-workspace-member.action"
import { getSuperAdminPermissions } from "../helpers"
import {
  createWorkspaceMemberAccountRequest,
  inviteWorkspaceMemberRequest,
} from "../schema/mutation"
import { WorkspaceMemberPermissionFields } from "./workspace-member-permission-fields"

/**
 * Two ways to add somebody, chosen with the toggle above the form:
 *  - `inviteLink` keeps the original shareable-code flow (the person accepts);
 *  - `createAccount` provisions the account and adds the member immediately,
 *    which is why it is root-tenant only (reseller workspaces must use a link
 *    so people join the reseller's own tenant).
 */
type AddMemberMode = "inviteLink" | "createAccount"

const ADD_MEMBER_MODES: AddMemberMode[] = ["inviteLink", "createAccount"]

const isAddMemberMode = (value: string | undefined): value is AddMemberMode =>
  ADD_MEMBER_MODES.includes(value as AddMemberMode)

export function InviteWorkspaceMemberDialog({
  atLimit = false,
  resellerWorkspace = false,
}: {
  atLimit?: boolean
  resellerWorkspace?: boolean
}) {
  const t = useTranslations()

  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<AddMemberMode>("inviteLink")
  const [invitationUrl, setInvitationUrl] = useState<string | null>(null)

  const [_, copy] = useCopyToClipboard()
  const handleCopy = () => {
    copy(invitationUrl ?? "").then(() => {
      toast.success(t("messages.copiedToClipboard"))
    })
  }

  const handleOpenChange = (open1: boolean) => {
    setOpen(open1)
    if (!open1) {
      setInvitationUrl(null)
      setMode("inviteLink")
    }
  }

  const handleModeChange = (values: string[]) => {
    const next = values[0]
    if (isAddMemberMode(next)) {
      setMode(next)
    }
  }

  const dialogTitle = t("actions.inviteFeature", {
    feature: t("fields.member.label"),
  })

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      {atLimit ? (
        <div className="flex items-center gap-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex">
                  <Button disabled>
                    <PlusIcon className="size-4" />
                    {dialogTitle}
                  </Button>
                </span>
              }
            />
            <TooltipContent>
              {t("billing.limitReached.teamMembers")}
            </TooltipContent>
          </Tooltip>
          {isCloud() && (
            <UpgradePlanButton size="sm" variant="outline">
              <CrownIcon aria-hidden className="size-4" />
              {t("actions.upgradePlan")}
            </UpgradePlanButton>
          )}
        </div>
      ) : (
        <DialogTrigger
          render={
            <Button>
              <PlusIcon className="size-4" />
              {dialogTitle}
            </Button>
          }
        />
      )}
      {/*
        The dialog caps at the viewport (minus the 1rem gutter on each side)
        and lays header, body and footer out as a flex column: the body owns
        the only scroll region, so the footer buttons stay visible however many
        switches are enabled, and short content (super admin on) renders with
        no scrollbar at all. A grid `1fr` row here squeezed the body by a few
        pixels and re-introduced a stray scrollbar. `overflow-hidden` keeps the
        page behind from scrolling along with the list.
      */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription />
        </DialogHeader>
        {invitationUrl && (
          <div className="flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain break-all">
            <p>{t("messages.copyInvitationUrlSuccess")}</p>
            <Link
              className="text-blue-500"
              href={invitationUrl}
              target="_blank"
            >
              {invitationUrl}
            </Link>
            <div className="flex items-center gap-2">
              <Button
                onClick={handleCopy}
                size="sm"
                type="button"
                variant="default"
              >
                <CopyIcon className="size-4" />
                {t("actions.copy")}
              </Button>
            </div>
          </div>
        )}
        {!invitationUrl && (
          <>
            <ToggleGroup
              aria-label={t("fields.member.label")}
              className="w-full"
              onValueChange={handleModeChange}
              value={[mode]}
              variant="outline"
            >
              <ToggleGroupItem className="flex-1" value="inviteLink">
                {t("actions.createInviteLink")}
              </ToggleGroupItem>
              {resellerWorkspace ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="flex flex-1">
                        <ToggleGroupItem
                          className="w-full"
                          disabled
                          value="createAccount"
                        >
                          {t("actions.createAccount")}
                        </ToggleGroupItem>
                      </span>
                    }
                  />
                  <TooltipContent>
                    {t("messages.resellerWorkspaceCreateAccountUnavailable")}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <ToggleGroupItem className="flex-1" value="createAccount">
                  {t("actions.createAccount")}
                </ToggleGroupItem>
              )}
            </ToggleGroup>
            {mode === "inviteLink" ? (
              <InviteLinkForm
                cancelHandler={() => setOpen(false)}
                submitHandler={(url: string) => setInvitationUrl(url)}
              />
            ) : (
              <CreateAccountForm onClose={() => setOpen(false)} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

type InviteLinkFormProps = {
  cancelHandler?: () => void
  submitHandler?: (invitationUrl: string) => void
}

function InviteLinkForm({ cancelHandler, submitHandler }: InviteLinkFormProps) {
  const workspaceId = useWorkspaceId()
  const invalidateUsers = useInvalidateUsers()

  const t = useTranslations()

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      inviteWorkspaceMemberAction.bind(null, workspaceId),
      zodResolver(inviteWorkspaceMemberRequest),
      {
        actionProps: {
          onSuccess: ({ data }) => {
            resetFormAndAction()
            toast.success(
              t("messages.createdSuccess", {
                feature: t("fields.workspaceMember.label"),
              }),
            )
            invalidateUsers()
            submitHandler?.(data.inviteUrl)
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
          },
        },
      },
    )

  return (
    <Form {...form}>
      <form
        className="flex min-h-0 flex-1 flex-col gap-6"
        onSubmit={handleSubmitWithAction}
      >
        {/*
          `py-2` is not decoration: the Switch primitive draws an 8px
          hit-area pseudo-element above and below itself, and an absolutely
          positioned child still counts as scrollable overflow. Without the
          padding a single switch produced a stray 7px scrollbar.
        */}
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain py-2">
          <Label>{t("fields.permissions.label")}</Label>
          <div className="flex flex-col gap-4">
            <WorkspaceMemberPermissionFields form={form} />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button
            onClick={() => cancelHandler?.()}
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

function CreateAccountForm({ onClose }: { onClose: () => void }) {
  const workspaceId = useWorkspaceId()
  const invalidateUsers = useInvalidateUsers()
  const router = useRouter()

  const t = useTranslations()

  const { form, handleSubmitWithAction, resetFormAndAction } =
    useHookFormAction(
      createWorkspaceMemberAccountAction.bind(null, workspaceId),
      zodResolver(createWorkspaceMemberAccountRequest),
      {
        actionProps: {
          onSuccess: ({ data }) => {
            resetFormAndAction()
            // One neutral message for both cases: the response deliberately
            // does not say whether the email already had an account.
            toast.success(
              t("messages.createAccountSuccess", { email: data.email }),
            )
            // Refreshes the assignee pickers' query cache…
            invalidateUsers()
            // …and re-renders the members table, whose rows come from an
            // async server component rather than that cache.
            router.refresh()
            onClose()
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
            email: "",
            name: "",
            permissions: getSuperAdminPermissions(),
          },
        },
      },
    )

  return (
    <Form {...form}>
      <form
        className="flex min-h-0 flex-1 flex-col gap-6"
        onSubmit={handleSubmitWithAction}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain py-2">
          <InputField
            autoComplete="off"
            label={t("fields.email.label")}
            name="email"
            placeholder={t("fields.email.placeholder")}
            required
            type="email"
          />
          <InputField
            autoComplete="off"
            label={t("fields.name.label")}
            name="name"
            placeholder={t("fields.name.placeholder")}
            type="text"
          />
          <Label>{t("fields.permissions.label")}</Label>
          <div className="flex flex-col gap-4">
            <WorkspaceMemberPermissionFields form={form} />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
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
            {t("actions.createFeature", { feature: t("fields.member.label") })}
          </Button>
        </div>
      </form>
    </Form>
  )
}
