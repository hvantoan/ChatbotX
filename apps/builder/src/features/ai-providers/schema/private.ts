import { aiAgentProviders } from "@inboxos.io/database/partials"
import z from "zod"
import {
  deleteWorkspaceAiModelRequest,
  importWorkspaceAiModelsRequest,
  listWorkspaceAiModelsRequest,
  testAiProviderConnectionRequest,
  testWorkspaceAiModelRequest,
  toggleWorkspaceAiModelRequest,
  updateWorkspaceAiDefaultsRequest,
  upsertWorkspaceAiModelRequest,
} from "./public"

const workspaceScoped = z.object({ workspaceId: z.string().trim().min(1) })

export const getWorkspaceAiDefaultsPrivateRequest = workspaceScoped

export const updateWorkspaceAiDefaultsPrivateRequest = workspaceScoped.and(
  updateWorkspaceAiDefaultsRequest,
)

export const listAiModelsPrivateRequest = workspaceScoped.extend({
  provider: aiAgentProviders.optional(),
  integrationId: z.string().trim().min(1).optional(),
})

export const getWorkspaceAiProviderHealthPrivateRequest = workspaceScoped

export const testAiProviderConnectionPrivateRequest = workspaceScoped.and(
  testAiProviderConnectionRequest,
)

export const listWorkspaceAiModelsPrivateRequest = workspaceScoped.and(
  listWorkspaceAiModelsRequest,
)

export const importWorkspaceAiModelsPrivateRequest = workspaceScoped.and(
  importWorkspaceAiModelsRequest,
)

export const upsertWorkspaceAiModelPrivateRequest = workspaceScoped.and(
  upsertWorkspaceAiModelRequest,
)

export const toggleWorkspaceAiModelPrivateRequest = workspaceScoped.and(
  toggleWorkspaceAiModelRequest,
)

export const deleteWorkspaceAiModelPrivateRequest = workspaceScoped.and(
  deleteWorkspaceAiModelRequest,
)

export const testWorkspaceAiModelPrivateRequest = workspaceScoped.and(
  testWorkspaceAiModelRequest,
)

export type ListAiModelsPrivateRequest = z.infer<
  typeof listAiModelsPrivateRequest
>

export {
  aiProviderConnectionTestResponse,
  deleteWorkspaceAiModelResponse,
  importWorkspaceAiModelsResponse,
  listAiModelsResponse,
  listWorkspaceAiModelsResponse,
  testWorkspaceAiModelResponse,
  workspaceAiDefaultsResource,
  workspaceAiModelResource,
  workspaceAiProviderHealthResponse,
} from "./public"
