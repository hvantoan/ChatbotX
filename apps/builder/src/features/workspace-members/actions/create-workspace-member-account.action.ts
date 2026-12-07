"use server"

import { workspaceMemberService } from "@inboxos.io/business"
import { InboxOSException } from "@inboxos.io/business/errors"
import { isCommunity } from "@/env"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  type CreateWorkspaceMemberAccountResponse,
  createWorkspaceMemberAccountRequest,
} from "../schema/mutation"

/**
 * The invite dialog's "Create account" option: provisions an account (mailed
 * temporary password) or reuses an existing one, then adds the person to this
 * workspace — no invite link. Everything else (reseller rejection, quota,
 * already-a-member, SMTP failure, permission resolution) is the shared
 * service's job, so the public `workspaceMembers.createAccount` procedure
 * behaves identically.
 */
export const createWorkspaceMemberAccountAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createWorkspaceMemberAccountRequest)
  .action(
    async ({
      ctx,
      parsedInput,
      bindArgsParsedInputs: [workspaceId],
    }): Promise<CreateWorkspaceMemberAccountResponse> => {
      const currentUserAndTargetWorkspace =
        await getCurrentUserAndTargetWorkspace(workspaceId)
      if (!currentUserAndTargetWorkspace) {
        throw new InboxOSException(
          "You are not authorized to add a workspace member",
          "superAdminRequired",
          403,
        )
      }

      if (
        !hasWorkspacePermission(
          currentUserAndTargetWorkspace.targetWorkspaceMember.permissions,
          "superAdmin",
        )
      ) {
        throw new InboxOSException(
          "You are not authorized to add a workspace member. You need to be a super admin to do this.",
          "superAdminRequired",
          403,
        )
      }

      const { memberId, userId, email } =
        await workspaceMemberService.createAccountAndAdd({
          workspaceId,
          actorUserId: ctx.user.id,
          email: parsedInput.email,
          name: parsedInput.name ?? undefined,
          permissions: parsedInput.permissions,
          communityEdition: isCommunity(),
        })

      // `created` stays inside the service: telling the admin whether the email
      // already had an account would disclose platform-wide account existence.
      return { memberId, userId, email }
    },
  )
