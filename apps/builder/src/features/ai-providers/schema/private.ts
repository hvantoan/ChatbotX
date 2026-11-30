import { aiAgentProviders } from "@inboxos.io/database/partials"
import z from "zod"
import { updateWorkspaceAiDefaultsRequest } from "./public"

const workspaceScoped = z.object({ workspaceId: z.string().trim().min(1) })

export const getWorkspaceAiDefaultsPrivateRequest = workspaceScoped

export const updateWorkspaceAiDefaultsPrivateRequest = workspaceScoped.and(
  updateWorkspaceAiDefaultsRequest,
)

export const listAiModelsPrivateRequest = workspaceScoped.extend({
  provider: aiAgentProviders.optional(),
  integrationId: z.string().trim().min(1).optional(),
})

export type ListAiModelsPrivateRequest = z.infer<
  typeof listAiModelsPrivateRequest
>

export { listAiModelsResponse, workspaceAiDefaultsResource } from "./public"
