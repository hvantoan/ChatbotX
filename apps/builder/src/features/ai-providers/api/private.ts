import {
  aiDefaultsService,
  aiProviderHealthService,
  workspaceAiModelService,
} from "@inboxos.io/business"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  listModelsForCaller,
  requireAiProvidersManageAccess,
  testProviderConnectionForCaller,
} from "../lib/access"
import {
  deleteWorkspaceAiModelPrivateRequest,
  getWorkspaceAiDefaultsPrivateRequest,
  getWorkspaceAiProviderHealthPrivateRequest,
  importWorkspaceAiModelsPrivateRequest,
  listAiModelsPrivateRequest,
  listWorkspaceAiModelsPrivateRequest,
  testAiProviderConnectionPrivateRequest,
  testWorkspaceAiModelPrivateRequest,
  toggleWorkspaceAiModelPrivateRequest,
  updateWorkspaceAiDefaultsPrivateRequest,
  upsertWorkspaceAiModelPrivateRequest,
} from "../schema/private"
import {
  aiProviderConnectionTestResponse,
  deleteWorkspaceAiModelResponse,
  importWorkspaceAiModelsResponse,
  listAiModelsResponse,
  listWorkspaceAiModelsResponse,
  testWorkspaceAiModelResponse,
  workspaceAiDefaultsResource,
  workspaceAiModelResource,
  workspaceAiProviderHealthResponse,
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

  getWorkspaceAiProviderHealthAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-providers/health",
      summary: "Get AI provider health",
      tags: ["AI Providers"],
    })
    .input(getWorkspaceAiProviderHealthPrivateRequest)
    .output(workspaceAiProviderHealthResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await aiProviderHealthService.getOverview({
        workspaceId: context.workspace.id,
      })
    }),

  testAiProviderConnectionAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ai-providers/test-connection",
      summary: "Test an AI provider connection",
      tags: ["AI Providers"],
    })
    .input(testAiProviderConnectionPrivateRequest)
    .output(aiProviderConnectionTestResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await testProviderConnectionForCaller({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
      })
    }),

  listWorkspaceAiModelsAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models",
      summary: "List persisted workspace AI models",
      tags: ["AI Providers"],
    })
    .input(listWorkspaceAiModelsPrivateRequest)
    .output(listWorkspaceAiModelsResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      const models = await workspaceAiModelService.list({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
        enabledOnly: input.enabledOnly,
      })
      return { models }
    }),

  importWorkspaceAiModelsAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models/import",
      summary: "Import AI models into workspace catalog",
      tags: ["AI Providers"],
    })
    .input(importWorkspaceAiModelsPrivateRequest)
    .output(importWorkspaceAiModelsResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      const models = await workspaceAiModelService.importModels({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
        models: input.models,
      })
      return { models }
    }),

  upsertWorkspaceAiModelAPI: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models",
      summary: "Add or update a custom workspace AI model",
      tags: ["AI Providers"],
    })
    .input(upsertWorkspaceAiModelPrivateRequest)
    .output(workspaceAiModelResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await workspaceAiModelService.upsertCustomModel({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
        modelId: input.modelId,
        label: input.label,
        capabilities: input.capabilities,
        enabled: input.enabled,
      })
    }),

  toggleWorkspaceAiModelAPI: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models/{id}/toggle",
      summary: "Enable or disable a workspace AI model",
      tags: ["AI Providers"],
    })
    .input(toggleWorkspaceAiModelPrivateRequest)
    .output(workspaceAiModelResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await workspaceAiModelService.toggleModel({
        workspaceId: context.workspace.id,
        id: input.id,
        enabled: input.enabled,
      })
    }),

  deleteWorkspaceAiModelAPI: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models/{id}",
      summary: "Delete a workspace AI model",
      tags: ["AI Providers"],
    })
    .input(deleteWorkspaceAiModelPrivateRequest)
    .output(deleteWorkspaceAiModelResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await workspaceAiModelService.deleteModel({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),

  testWorkspaceAiModelAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ai-providers/catalog-models/{id}/test",
      summary: "Test a specific workspace AI model",
      tags: ["AI Providers"],
    })
    .input(testWorkspaceAiModelPrivateRequest)
    .output(testWorkspaceAiModelResponse)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      requireAiProvidersManageAccess(context.workspaceMember.permissions)
      return await workspaceAiModelService.testModel({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),
}
