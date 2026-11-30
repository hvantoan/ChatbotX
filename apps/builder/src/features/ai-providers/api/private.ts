import { aiDefaultsService } from "@inboxos.io/business"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  listModelsForCaller,
  requireAiProvidersManageAccess,
} from "../lib/access"
import {
  getWorkspaceAiDefaultsPrivateRequest,
  listAiModelsPrivateRequest,
  updateWorkspaceAiDefaultsPrivateRequest,
} from "../schema/private"
import {
  listAiModelsResponse,
  workspaceAiDefaultsResource,
} from "../schema/public"

/**
 * The settings UI's path to the same three operations the public API exposes.
 * Both call the same business services; this one is session-authenticated and
 * gated on the caller's member permissions.
 */
export const aiProvidersPrivateAPIs = {
  getWorkspaceAiDefaultsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-providers/defaults",
      summary: "Get workspace AI defaults",
      tags: ["AI Providers"],
    })
    .input(getWorkspaceAiDefaultsPrivateRequest)
    .output(workspaceAiDefaultsResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await aiDefaultsService.get(context.workspace.id)
    }),

  updateWorkspaceAiDefaultsAPI: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ai-providers/defaults",
      summary: "Update workspace AI defaults",
      tags: ["AI Providers"],
    })
    .input(updateWorkspaceAiDefaultsPrivateRequest)
    .output(workspaceAiDefaultsResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await aiDefaultsService.update({
        workspaceId: context.workspace.id,
        classifyModels: input.classifyModels,
        llmModels: input.llmModels,
      })
    }),

  listAiProviderModelsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-providers/models",
      summary: "List AI provider models",
      tags: ["AI Providers"],
    })
    .input(listAiModelsPrivateRequest)
    .output(listAiModelsResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await listModelsForCaller({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
      })
    }),
}
