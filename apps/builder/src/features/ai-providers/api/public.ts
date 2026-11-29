import { aiDefaultsService } from "@inboxos.io/business"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingAiModels,
  possibleErrorsOnUpdatingAiDefaults,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  listModelsForCaller,
  requireAiProvidersManageAccess,
} from "../lib/access"
import {
  listAiModelsRequest,
  listAiModelsResponse,
  updateWorkspaceAiDefaultsRequest,
  workspaceAiDefaultsResource,
} from "../schema/public"

// AI providers and their models are automation infrastructure, the same scope
// axis the AI agents and the Master Agent sit on.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("automation")

export const aiProvidersPublicRouter = {
  getDefaults: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-providers/defaults",
      summary: "Get workspace AI defaults",
      description:
        "Returns the workspace's two default model lists: `classifyModels` (the cheap models the Master Agent router, AI handoff re-entry, comment moderation and TikTok high-intent run on) and `llmModels` (the reply models any AI feature uses when it has no list of its own). Call `aiProviders.updateDefaults` to change them and `aiProviders.listModels` to discover real model ids first.",
      tags: ["AI Providers"],
      spec: mcpSpec({ visibility: "default" }),
    })
    .output(workspaceAiDefaultsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) => {
      if (context.member) {
        requireAiProvidersManageAccess(context.member.permissions)
      }
      return await aiDefaultsService.get(context.workspace.id)
    }),

  updateDefaults: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ai-providers/defaults",
      summary: "Update workspace AI defaults",
      description:
        "Replaces one or both workspace default model lists. Every entry must name a provider or OpenAI-compatible connection that is already connected in this workspace; an omitted list is left unchanged. Setting a default is how a workspace makes the Master Agent and the classifiers work without configuring each feature separately: call `aiProviders.listModels` for real model ids, then save the ordered fallback list here.",
      tags: ["AI Providers"],
      spec: mcpSpec({ visibility: "default", hitlPolicy: "confirm_diff" }),
    })
    .input(updateWorkspaceAiDefaultsRequest)
    .output(workspaceAiDefaultsResource)
    .errors(possibleErrorsOnUpdatingAiDefaults)
    .handler(async ({ context, input }) => {
      if (context.member) {
        requireAiProvidersManageAccess(context.member.permissions)
      }
      return await aiDefaultsService.update({
        workspaceId: context.workspace.id,
        classifyModels: input.classifyModels,
        llmModels: input.llmModels,
      })
    }),

  listModels: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-providers/models",
      summary: "List AI provider models",
      description:
        "Asks a connected provider for the models it currently serves, so a caller can pick a real model id instead of guessing. Pass `provider` for a built-in provider (openai, gemini, claude, deepseek, openrouter, muse) or `integrationId` for an OpenAI-compatible connection. Nothing is persisted and the answer is cached for at most five minutes; save a list with `aiProviders.updateDefaults`. A provider that lists nothing still accepts a manually typed model id.",
      tags: ["AI Providers"],
      spec: mcpSpec({ visibility: "default" }),
    })
    .input(listAiModelsRequest)
    .output(listAiModelsResponse)
    .errors(possibleErrorsOnListingAiModels)
    .handler(async ({ context, input }) => {
      if (context.member) {
        requireAiProvidersManageAccess(context.member.permissions)
      }
      return await listModelsForCaller({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
      })
    }),
}
