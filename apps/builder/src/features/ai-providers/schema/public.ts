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
