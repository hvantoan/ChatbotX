import {
  aiAgentProviderModels,
  aiAgentProviders,
} from "@inboxos.io/database/partials"
import z from "zod"

const CLASSIFY_HINT =
  "Cheap model used for classification: the Master Agent's router, AI handoff re-entry, comment moderation and TikTok high-intent detection."

export const workspaceAiDefaultsResource = z.object({
  classifyModels: z
    .array(z.unknown())
    .describe(
      `Ordered fallback list of models for classification work, using the workspace's connected AI connections. ${CLASSIFY_HINT}`,
    ),
  llmModels: z
    .array(z.unknown())
    .describe(
      "Ordered fallback list of reply models. Any feature that has no model list of its own (an AI agent, the Master Agent, an LLM flow step) uses this one.",
    ),
})

export const updateWorkspaceAiDefaultsRequest = z.object({
  classifyModels: aiAgentProviderModels
    .optional()
    .describe(
      `Replaces the whole Classify list, in fallback order. Entries use \`{ "provider": "openai", "model": "gpt-5-mini" }\` or \`{ "kind": "openaiCompatible", "integrationId": "...", "model": "..." }\`, and every provider must already be connected. Omit to keep the current list. ${CLASSIFY_HINT}`,
    ),
  llmModels: aiAgentProviderModels
    .optional()
    .describe(
      "Replaces the whole LLM list, in fallback order. Same entry shapes as `classifyModels`. Omit to keep the current list.",
    ),
})

export const listAiModelsRequest = z.object({
  provider: aiAgentProviders
    .optional()
    .describe(
      "Built-in provider whose models to list, e.g. `openai`. Provide this or `integrationId`, never both.",
    ),
  integrationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Id of an OpenAI-compatible connection in this workspace (`GET /v1/openai-compatible-connections`). Its `/models` endpoint is listed. Provide this or `provider`, never both.",
    ),
})

export const aiModelResource = z.object({
  id: z
    .string()
    .describe("Model id to store in a model list or pass to an AI feature."),
  label: z
    .string()
    .optional()
    .describe("Human-friendly name, when the provider publishes one."),
})

export const listAiModelsResponse = z.object({
  models: z.array(aiModelResource).describe("Models the provider reports."),
  manualAllowed: z
    .literal(true)
    .describe(
      "Always true: a provider that lists nothing can still be used by typing a model id.",
    ),
})

export const aiProviderHealthState = z.enum([
  "healthy",
  "invalidKey",
  "temporary",
])

export const aiProviderHealthEntry = z.object({
  provider: z
    .union([aiAgentProviders, z.literal("openaiCompatible")])
    .describe(
      "A built-in provider, or `openaiCompatible` for one OpenAI-compatible connection (`integrationId`).",
    ),
  integrationId: z
    .string()
    .optional()
    .describe("The OpenAI-compatible connection this entry describes."),
  name: z
    .string()
    .optional()
    .describe("The connection's display name, when it has one."),
  state: aiProviderHealthState.describe(
    "`healthy`, `invalidKey` (the provider rejected the key; it never recovers by time) or `temporary` (three consecutive failures in 15 minutes; retried automatically after 10 minutes).",
  ),
  usable: z
    .boolean()
    .describe("False while the fallback chain skips this provider."),
  reason: z
    .string()
    .optional()
    .describe(
      "Short cause of the last failure, e.g. `invalid_api_key`, `http_429`, `transport_timeout`.",
    ),
  since: z
    .string()
    .optional()
    .describe("ISO timestamp of the failure that set the current state."),
})

export const workspaceAiProviderHealthResponse = z.object({
  providers: z
    .array(aiProviderHealthEntry)
    .describe(
      "Every AI provider or OpenAI-compatible connection configured here.",
    ),
  usableCount: z
    .number()
    .int()
    .describe("How many of them the fallback chain will currently try."),
  warning: z
    .boolean()
    .describe(
      "True when at most one configured provider is usable: the next failure leaves the bot with no backup.",
    ),
})

export const testAiProviderConnectionRequest = z.object({
  provider: aiAgentProviders
    .optional()
    .describe(
      "Built-in provider to test, e.g. `openai`. Provide this or `integrationId`, never both.",
    ),
  integrationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Id of an OpenAI-compatible connection in this workspace (`GET /v1/openai-compatible-connections`). Provide this or `provider`, never both.",
    ),
})

export const aiProviderConnectionTestResponse = z.object({
  status: z
    .enum(["ok", "invalidKey", "unreachable", "notConnected"])
    .describe(
      "`ok` clears any recorded failure; `invalidKey` records a permanent exclusion; `unreachable` records a temporary failure; `notConnected` means nothing is stored for this provider.",
    ),
  provider: z
    .union([aiAgentProviders, z.literal("openaiCompatible")])
    .describe("The provider this result belongs to."),
  integrationId: z
    .string()
    .optional()
    .describe("The OpenAI-compatible connection this result belongs to."),
})
