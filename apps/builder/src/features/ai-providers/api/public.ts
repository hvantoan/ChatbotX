import {
  aiDefaultsService,
  aiProviderHealthService,
} from "@inboxos.io/business"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingAiModels,
  possibleErrorsOnTestingAiProviderConnection,
  possibleErrorsOnUpdatingAiDefaults,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  listModelsForCaller,
  requireAiProvidersManageAccess,
  testProviderConnectionForCaller,
} from "../lib/access"
import {
  aiProviderConnectionTestResponse,
  listAiModelsRequest,
  listAiModelsResponse,
  testAiProviderConnectionRequest,
  updateWorkspaceAiDefaultsRequest,
  workspaceAiDefaultsResource,
  workspaceAiProviderHealthResponse,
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

  health: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-providers/health",
      summary: "Get AI provider health",
      description:
        "Reports, per configured provider, whether the fallback chain currently skips it and why. Health is passive: it is derived from real calls (a rejected key, or three consecutive failures within 15 minutes) plus a manual `aiProviders.testConnection`, never from a periodic probe. `warning` is true when at most one provider is usable, i.e. the next failure leaves no backup. A key the provider rejected never recovers by time; save the connection again or pass a test to clear it. The chain never becomes empty: when every provider is unhealthy the first configured one is still tried.",
      tags: ["AI Providers"],
      spec: mcpSpec({ visibility: "hidden" }),
    })
    .output(workspaceAiProviderHealthResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) => {
      if (context.member) {
        requireAiProvidersManageAccess(context.member.permissions)
      }
      return await aiProviderHealthService.getOverview({
        workspaceId: context.workspace.id,
      })
    }),

  testConnection: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-providers/test-connection",
      summary: "Test an AI provider connection",
      description:
        "Sends the cheapest real request a provider offers (its model listing, with a short timeout) and overwrites the recorded health with the outcome: `ok` clears a previous failure, `invalidKey` records a permanent exclusion, `unreachable` records a temporary one. A provider that is not connected returns `notConnected` and nothing is stored. Use this after saving new credentials instead of waiting for the next live call.",
      tags: ["AI Providers"],
      spec: mcpSpec({ visibility: "hidden" }),
    })
    .input(testAiProviderConnectionRequest)
    .output(aiProviderConnectionTestResponse)
    .errors(possibleErrorsOnTestingAiProviderConnection)
    .handler(async ({ context, input }) => {
      if (context.member) {
        requireAiProvidersManageAccess(context.member.permissions)
      }
      return await testProviderConnectionForCaller({
        workspaceId: context.workspace.id,
        provider: input.provider,
        integrationId: input.integrationId,
      })
    }),
}
