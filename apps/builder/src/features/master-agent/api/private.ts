import {
  masterAgentService,
  normalizeMasterAgentPermissions,
} from "@inboxos.io/business"
import { InboxOSException } from "@inboxos.io/business/errors"
import { executePendingActionConfirmation } from "@/lib/master-agent/execute-pending-action"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  getMasterAgentSessionPrivateRequest,
  listMasterAgentSessionsPrivateRequest,
  masterAgentChatSessionResource,
  masterAgentPendingActionIdRequest,
  masterAgentWorkspaceRequest,
  sendMasterAgentMessagePrivateRequest,
  updateMasterAgentConfigPrivateRequest,
} from "../schema/private"
import {
  decideMasterAgentPendingActionResponse,
  listMasterAgentSessionsResponse,
  masterAgentConfigResource,
  masterAgentPendingActionCountResource,
  masterAgentPendingActionResource,
} from "../schema/public"

/**
 * Changing the agent's brain (models, prompt, approval mode) is the Master
 * Agent's "manage" level. Every member with "use" can still chat and review;
 * the public API enforces the real per-operation permissions through the
 * credential scopes.
 */
function requireMasterAgentAdmin(permissions: unknown): void {
  if (!normalizeMasterAgentPermissions(permissions as never).manage) {
    throw new InboxOSException(
      "You need the masterAgentManage permission to configure the Master Agent.",
      "masterAgentForbidden",
      403,
    )
  }
}

/** Chats and the sessions list need "use"; that is the 403 for everyone else. */
function requireMasterAgentUse(permissions: unknown): void {
  if (!normalizeMasterAgentPermissions(permissions as never).use) {
    throw new InboxOSException(
      "You need the masterAgentUse permission to chat with the Master Agent.",
      "masterAgentForbidden",
      403,
    )
  }
}

export const masterAgentPrivateAPIs = {
  sendMasterAgentMessageAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/master-agent/messages",
      summary: "Send message to Master Agent",
      tags: ["Master Agent"],
    })
    .input(sendMasterAgentMessagePrivateRequest)
    .output(masterAgentChatSessionResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      return await masterAgentService.sendMessage({
        workspaceId: context.workspace.id,
        memberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
        message: input.message,
        sessionId: input.sessionId ?? null,
        context: input.context ?? null,
      })
    }),

  listMasterAgentSessionsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/master-agent/sessions",
      summary: "List Master Agent sessions",
      tags: ["Master Agent"],
    })
    .input(listMasterAgentSessionsPrivateRequest)
    .output(listMasterAgentSessionsResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      return await masterAgentService.listSessions({
        workspaceId: context.workspace.id,
        memberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
        cursor: input.cursor ?? null,
        limit: input.limit,
        q: input.q ?? null,
      })
    }),

  countMasterAgentPendingActionsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/master-agent/pending-actions/count",
      summary: "Count pending Master Agent actions",
      tags: ["Master Agent"],
    })
    .input(masterAgentWorkspaceRequest)
    .output(masterAgentPendingActionCountResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      const count = await masterAgentService.countPendingActions({
        workspaceId: context.workspace.id,
        memberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
      })
      return { count }
    }),

  getMasterAgentSessionAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/master-agent/sessions/{sessionId}",
      summary: "Get Master Agent session",
      tags: ["Master Agent"],
    })
    .input(getMasterAgentSessionPrivateRequest)
    .output(masterAgentChatSessionResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      return await masterAgentService.getSession({
        workspaceId: context.workspace.id,
        sessionId: input.sessionId,
        viewerMemberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
        withTrace: true,
      })
    }),

  getMasterAgentConfigAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/master-agent/config",
      summary: "Get Master Agent configuration",
      tags: ["Master Agent"],
    })
    .input(masterAgentWorkspaceRequest)
    .output(masterAgentConfigResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(
      async ({ context }) =>
        await masterAgentService.getConfigView({
          workspaceId: context.workspace.id,
        }),
    ),

  updateMasterAgentConfigAPI: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/master-agent/config",
      summary: "Update Master Agent configuration",
      tags: ["Master Agent"],
    })
    .input(updateMasterAgentConfigPrivateRequest)
    .output(masterAgentConfigResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentAdmin(context.workspaceMember.permissions)
      return await masterAgentService.upsertConfig({
        workspaceId: context.workspace.id,
        enabled: input.enabled,
        autoApproveDiff: input.autoApproveDiff,
        prompt: input.prompt,
        llmModels: input.llmModels,
        classifyModels: input.classifyModels,
      })
    }),

  confirmMasterAgentPendingActionAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/master-agent/pending-actions/{actionId}/confirm",
      summary: "Confirm pending Master Agent action",
      tags: ["Master Agent"],
    })
    .input(masterAgentPendingActionIdRequest)
    .output(decideMasterAgentPendingActionResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      return await executePendingActionConfirmation({
        workspaceId: context.workspace.id,
        actionId: input.actionId,
        memberId: context.user.id,
        viewerMemberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
      })
    }),

  rejectMasterAgentPendingActionAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/master-agent/pending-actions/{actionId}/reject",
      summary: "Reject pending Master Agent action",
      tags: ["Master Agent"],
    })
    .input(masterAgentPendingActionIdRequest)
    .output(masterAgentPendingActionResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireMasterAgentUse(context.workspaceMember.permissions)
      return await masterAgentService.rejectPendingAction({
        workspaceId: context.workspace.id,
        actionId: input.actionId,
        decidedById: context.user.id,
        viewerMemberId: context.user.id,
        viewerIsSuperAdmin:
          context.workspaceMember.permissions.superAdmin === true,
      })
    }),
}
