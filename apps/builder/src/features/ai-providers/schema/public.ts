import {
  aiAgentProviderModels,
  aiAgentProviders,
  workspaceAiModelCapabilitiesSchema,
  workspaceAiModelProviders,
  workspaceAiModelSources,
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
  capabilities: workspaceAiModelCapabilitiesSchema
    .optional()
    .describe(
      "Auto-detected capabilities returned by the provider when available.",
    ),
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

export const workspaceAiModelResource = z.object({
  id: z.string(),
  provider: workspaceAiModelProviders,
  integrationId: z.string().nullable(),
  modelId: z.string(),
  label: z.string(),
  source: workspaceAiModelSources,
  enabled: z.boolean(),
  capabilities: workspaceAiModelCapabilitiesSchema,
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
})

export const listWorkspaceAiModelsRequest = z.object({
  provider: workspaceAiModelProviders
    .optional()
    .describe("Filter models by provider."),
  integrationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Filter OpenAI-compatible models by connection id."),
  enabledOnly: z.coerce
    .boolean()
    .optional()
    .describe("Return only enabled models when true."),
})

export const listWorkspaceAiModelsResponse = z.object({
  models: z.array(workspaceAiModelResource),
})

export const importWorkspaceAiModelsRequest = z.object({
  provider: workspaceAiModelProviders.describe(
    "Provider owning the imported models.",
  ),
  integrationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("OpenAI-compatible connection id when importing from one."),
  models: z
    .array(
      z.object({
        modelId: z.string().trim().min(1).max(200),
        label: z.string().trim().max(200).optional(),
        capabilities: workspaceAiModelCapabilitiesSchema.optional(),
      }),
    )
    .min(1)
    .max(200)
    .describe("Batch of discovered models to persist."),
})

export const importWorkspaceAiModelsResponse = z.object({
  models: z.array(workspaceAiModelResource),
})

export const upsertWorkspaceAiModelRequest = z.object({
  provider: workspaceAiModelProviders.describe(
    "Provider owning the custom model.",
  ),
  integrationId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("OpenAI-compatible connection id when applicable."),
  modelId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("Model id expected by the provider API."),
  label: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("Human-readable label shown in selectors."),
  capabilities: workspaceAiModelCapabilitiesSchema
    .optional()
    .describe("Declared model capabilities and role."),
  enabled: z
    .boolean()
    .optional()
    .describe("Whether the model is selectable in workspace dropdowns."),
})

export const toggleWorkspaceAiModelRequest = z.object({
  id: z.string().trim().min(1).describe("Workspace AI model id."),
  enabled: z.boolean().describe("New enabled state for the model."),
})

export const deleteWorkspaceAiModelRequest = z.object({
  id: z.string().trim().min(1).describe("Workspace AI model id to delete."),
})

export const deleteWorkspaceAiModelResponse = z.object({
  deleted: z.literal(true),
  id: z.string(),
})

export const testWorkspaceAiModelRequest = z.object({
  id: z.string().trim().min(1).describe("Workspace AI model id to probe."),
})

export const testWorkspaceAiModelResponse = z.object({
  status: z.enum([
    "ok",
    "invalidKey",
    "modelNotFound",
    "unreachable",
    "unsupported",
  ]),
  id: z.string(),
  modelId: z.string(),
  provider: workspaceAiModelProviders,
  latencyMs: z.number().int().nonnegative(),
  dimensions: z.number().int().positive().optional(),
  message: z.string().optional(),
})
