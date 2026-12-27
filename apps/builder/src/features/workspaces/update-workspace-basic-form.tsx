"use client"

import { zodResolver } from "@hookform/resolvers/zod"
import { InputField } from "@inboxos.io/ui/components/form/input-field"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Card, CardContent } from "@inboxos.io/ui/components/ui/card"
import { Form } from "@inboxos.io/ui/components/ui/form"
import { Input } from "@inboxos.io/ui/components/ui/input"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { CopyIcon, Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { AvatarUploadField } from "@/components/avatar-upload-field"
import { SettingRow } from "@/components/setting-row"
import { useTenantSettings } from "@/features/tenant"
import type { WorkspaceResource } from "@/features/workspaces/schema/resource"
import { authClient } from "@/lib/auth/auth-client"
import { updateWorkspaceBasicAction } from "./actions/update-workspace-action"
import { getWorkspaceLogoUrl } from "./helpers"
import { updateWorkspaceBasicRequest } from "./schema/update-workspace-schema"

export function UpdateWorkspaceBasicForm({
  workspace,
}: {
  workspace: WorkspaceResource
}) {
  const t = useTranslations()
  const router = useRouter()

  const session = authClient.useSession()
  const { storageUrl } = useTenantSettings()

  const [_, copyToClipboard] = useCopyToClipboard()
  const onCopy = (value: string) => {
    copyToClipboard(value).then(() => {
      toast.success(t("messages.copiedToClipboard"))
    })
  }

  const { form, handleSubmitWithAction } = useHookFormAction(
    updateWorkspaceBasicAction.bind(null, workspace.id),
    zodResolver(updateWorkspaceBasicRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.workspace.label"),
            }),
          )
          router.refresh()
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
          name: workspace.name,
          logo: workspace.logo,
        },
      },
      errorMapProps: {},
    },
  )

  const nameValue = form.watch("name")
  const logoPath = form.watch("logo")
  const logoUrl = getWorkspaceLogoUrl({ logo: logoPath ?? null }, storageUrl)
  const displayName = nameValue?.trim() || workspace.name
  const initials = displayName.slice(0, 2).toUpperCase()

  return (
    <Card>
      <CardContent>
        <Form {...form}>
          <form
            className="flex flex-col gap-2"
            onSubmit={handleSubmitWithAction}
          >
            <SettingRow
              description={t("fields.workspaceId.description")}
              label={t("fields.workspaceId.label")}
            >
              <div className="flex gap-x-2">
                <Input
                  className="min-w-0 flex-1 font-mono text-xs tabular-nums"
                  disabled
                  readOnly
                  value={workspace.id}
                />
                <Button
                  onClick={() => onCopy(workspace.id)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            </SettingRow>

            <SettingRow description={""} label={t("fields.userId.label")}>
              <div className="flex gap-x-2">
                <Input
                  className="min-w-0 flex-1 font-mono text-xs tabular-nums"
                  disabled
                  readOnly
                  value={session?.data?.user.id ?? ""}
                />
                <Button
                  onClick={() => onCopy(session?.data?.user.id ?? "")}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            </SettingRow>

            <SettingRow description={""} label={t("fields.name.label")}>
              <InputField name="name" />
            </SettingRow>

            <SettingRow description={""} label={t("fields.logo.label")}>
              <div className="flex items-center gap-3">
                <AvatarUploadField
                  alt={displayName}
                  fallbackText={initials}
                  onUploaded={(filePath) => {
                    form.setValue("logo", filePath, { shouldDirty: true })
                  }}
                  previewUrl={logoUrl}
                  shape="rounded"
                  uploadLabel={t("actions.uploadFile")}
                  uploadPath={`public/space/${workspace.id}/logos`}
                  workspaceId={workspace.id}
                />
              </div>
            </SettingRow>

            <div className="flex items-center justify-end gap-2 border-border border-t pt-4">
              {form.formState.isDirty && (
                <Button
                  onClick={() => form.reset()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("actions.cancel")}
                </Button>
              )}
              <Button
                disabled={
                  !(form.formState.isDirty && form.formState.isValid) ||
                  form.formState.isSubmitting
                }
                size="sm"
                type="submit"
              >
                {form.formState.isSubmitting && (
                  <Loader2Icon className="animate-spin" />
                )}
                {t("actions.save")}
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}
