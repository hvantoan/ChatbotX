import { aiAgentProviders } from "@inboxos.io/database/partials"
import z from "zod"
import {
  testAiProviderConnectionRequest,
  updateWorkspaceAiDefaultsRequest,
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

export type ListAiModelsPrivateRequest = z.infer<
  typeof listAiModelsPrivateRequest
>

export {
  aiProviderConnectionTestResponse,
  listAiModelsResponse,
  workspaceAiDefaultsResource,
  workspaceAiProviderHealthResponse,
} from "./public"
