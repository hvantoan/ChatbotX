import { workspaceMemberService } from "@inboxos.io/business"
import {
  InboxOSException,
  notFoundException,
} from "@inboxos.io/business/errors"
import { isCommunity } from "@/env"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingWorkspaceMemberAccount,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import { withPublicPaging } from "@/lib/public-api/list"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { getWorkspaceMember, listWorkspaceMembers } from "../queries"
import {
  createWorkspaceMemberAccountRequest,
  createWorkspaceMemberAccountResponse,
} from "../schema/mutation"
import {
  getWorkspaceMemberRequest,
  getWorkspaceMemberResponse,
  listWorkspaceMembersRequest,
  listWorkspaceMembersResponse,
} from "../schema/query"

// Reading the roster is inbox-level information (who can answer conversations);
// creating an account is workspace administration, so it sits on the settings
// scope and a token limited to `inbox` cannot mint people.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")
const workspaceSettingsTokenAuthAPI = workspaceTokenAuthAPIForScope("settings")

export const workspaceMembersPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/members",
      summary: "List workspace members",
      description:
        "Use this to find workspace member ids before inspecting one with `workspaceMembers.get`. Returns members in this workspace.",
      tags: ["Members"],
    })
    .input(
      withPublicPaging(listWorkspaceMembersRequest.omit({ workspaceId: true })),
    )
    .output(listWorkspaceMembersResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listWorkspaceMembers({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/members/{memberId}",
      summary: "Get workspace member",
      description:
        "Returns one workspace member. Use `workspaceMembers.list` to find its id first.",
      tags: ["Members"],
    })
    .input(getWorkspaceMemberRequest.omit({ workspaceId: true }))
    .output(getWorkspaceMemberResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const member = await getWorkspaceMember({
        ...input,
        workspaceId: context.workspace.id,
      })
      if (!member) {
        throw notFoundException("Member not found")
      }
      return member
    }),

  createAccount: workspaceSettingsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/members",
      summary: "Create member account",
      description:
        "Adds one person to this workspace without an invite link. An email with no account gets a new account whose temporary password is mailed to it and must be changed at first sign-in; an email that already has an account is only added here, keeping its current password. Refused (409) when the email already belongs to a member. Not available in a reseller workspace.",
      tags: ["Members"],
      // Hidden from `tools/list` (the curated default set is a deliberate
      // budget): reachable through MCP's `search_tools`/`call_tool`, and marked
      // outbound because it mails a temporary password.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      successStatus: 201,
    })
    .input(createWorkspaceMemberAccountRequest)
    .output(createWorkspaceMemberAccountResponse)
    .errors(possibleErrorsOnCreatingWorkspaceMemberAccount)
    .handler(async ({ context, input }) => {
      // A workspace API token carries no member identity and is already bound
      // to the `settings` scope. A member principal (mobile session or the
      // Master Agent acting for a user) must be a super admin, matching the
      // builder action's gate.
      if (context.member && context.member.permissions.superAdmin !== true) {
        throw new InboxOSException(
          "You need to be a super admin to create a workspace member account.",
          "superAdminRequired",
          403,
        )
      }
      const { memberId, userId, email } =
        await workspaceMemberService.createAccountAndAdd({
          workspaceId: context.workspace.id,
          actorUserId: context.user?.id,
          email: input.email,
          name: input.name ?? undefined,
          permissions: input.permissions,
          communityEdition: isCommunity(),
        })

      // `created` never leaves the service: whether the email already had a
      // platform account is not the caller's to learn.
      return { memberId, userId, email }
    }),
}
