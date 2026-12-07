import { workspaceMemberPermissionsSchema } from "@inboxos.io/database/partials"
import { z } from "zod"

/**
 * Shared with the admin console's create-workspace-for-an-owner dialog
 * (`@/enterprise/features/admin-workspaces/schema`), which reuses this same
 * permission set for the members it attaches.
 */
export const workspaceMemberPermissionsRequest =
  workspaceMemberPermissionsSchema.refine(
    (val) => Object.values(val).some(Boolean),
    {
      message: "At least one permission must be selected.",
      path: ["permissions"],
    },
  )

export const inviteWorkspaceMemberRequest = z.object({
  permissions: workspaceMemberPermissionsRequest,
})
export type InviteWorkspaceMemberRequest = z.infer<
  typeof inviteWorkspaceMemberRequest
>

/**
 * "Create account" in the invite dialog: the same permission set as an invite
 * link, plus the email (and optional name) the account is addressed to. Shared
 * by the builder server action and the public `workspaceMembers.createAccount`
 * procedure, which call the same service method.
 */
export const createWorkspaceMemberAccountRequest = z.object({
  email: z
    .email()
    .max(255)
    .describe(
      "Email of the person to add. An email that already has an account reuses it (no password is mailed); any other email gets a new account with a temporary password emailed to it. The response does not disclose which case applied.",
    ),
  name: z
    .string()
    .trim()
    .max(255)
    .nullish()
    .describe(
      "Display name for a newly created account. Ignored when the email already has an account.",
    ),
  permissions: workspaceMemberPermissionsRequest.describe(
    "Permissions granted in this workspace. `superAdmin` grants every other permission; send at least one `true` flag.",
  ),
})
export type CreateWorkspaceMemberAccountRequest = z.infer<
  typeof createWorkspaceMemberAccountRequest
>

export const createWorkspaceMemberAccountResponse = z.object({
  memberId: z.string().describe("Id of the new workspace member."),
  userId: z.string().describe("Id of the user behind the membership."),
  email: z
    .string()
    .describe("Normalized email the membership was created for."),
})
export type CreateWorkspaceMemberAccountResponse = z.infer<
  typeof createWorkspaceMemberAccountResponse
>

export const updateWorkspaceMemberRequest = inviteWorkspaceMemberRequest.extend(
  {
    notificationTypes: z.object({
      notifyAdmin: z.boolean(),
      newMessageToHuman: z.boolean(),
      newOrder: z.boolean(),
    }),
    notificationChannels: z.object({
      messenger: z.boolean(),
      email: z.boolean(),
      telegram: z.boolean(),
      browser: z.boolean(),
    }),
  },
)
export type UpdateWorkspaceMemberRequest = z.infer<
  typeof updateWorkspaceMemberRequest
>
