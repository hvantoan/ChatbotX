import type { AIAgentProvider } from "@inboxos.io/database/partials"
import type { StoredAiModel } from "./types"

/**
 * One provider's "list models" call, reduced to what the UI needs. The parser
 * is deliberately tolerant: only an `id` is required, everything else is
 * optional, because every provider's list shape drifts independently.
 */
export type AiModelAdapter = {
  url: (apiKey: string) => string
  headers: (apiKey: string) => Record<string, string>
  parse: (body: unknown) => StoredAiModel[]
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

/** OpenAI standard: `{ data: [{ id, ... }] }`. */
const parseOpenAiStandard = (body: unknown): StoredAiModel[] => {
  const data = asRecord(body)?.data
  return asArray(data)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => ({
      id: typeof entry.id === "string" ? entry.id : "",
      label: typeof entry.name === "string" ? entry.name : undefined,
    }))
    .filter((model) => model.id.length > 0)
}

/** Gemini: `{ models: [{ name: "models/gemini-2.5-pro", ... }] }`. */
const parseGemini = (body: unknown): StoredModel[] => {
  const models = asRecord(body)?.models
  return asArray(models)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .filter((entry) => {
      const methods = asArray(entry.supportedGenerationMethods)
      // Embedding/transcription models cannot answer a chat turn; a list that
      // does not say is kept, because providers omit the field.
      return methods.length === 0 || methods.includes("generateContent")
    })
    .map((entry) => {
      const name = typeof entry.name === "string" ? entry.name : ""
      const id = name.replace(GEMINI_MODEL_PREFIX, "")
      return {
        id,
        label:
          typeof entry.displayName === "string" ? entry.displayName : undefined,
      }
    })
    .filter((model) => model.id.length > 0)
}

type StoredModel = StoredAiModel

const bearer = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` })

/**
 * Built-in providers. Each entry's URL and headers mirror the probe its
 * connect form already uses (`integration-ai-provider/verify.ts`), so a key
 * that verifies there lists models here.
 */
export const providerModelAdapters: Record<AIAgentProvider, AiModelAdapter> = {
  openai: {
    url: () => "https://api.openai.com/v1/models",
    headers: bearer,
    parse: parseOpenAiStandard,
  },
  openrouter: {
    url: () => "https://openrouter.ai/api/v1/models",
    headers: bearer,
    parse: parseOpenAiStandard,
  },
  deepseek: {
    url: () => "https://api.deepseek.com/models",
    headers: bearer,
    parse: parseOpenAiStandard,
  },
  muse: {
    // The same base URL the Muse model client uses.
    url: () => "https://api.meta.ai/v1/models",
    headers: bearer,
    parse: parseOpenAiStandard,
  },
  claude: {
    url: () => "https://api.anthropic.com/v1/models",
    headers: (apiKey) => ({
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    }),
    parse: parseOpenAiStandard,
  },
  gemini: {
    url: (apiKey) =>
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
    headers: () => ({}),
    parse: parseGemini,
  },
}

const TRAILING_SLASHES = /\/+$/
/** Gemini names its models `models/gemini-2.5-pro`; callers want the bare id. */
const GEMINI_MODEL_PREFIX = /^models\//

/** OpenAI-compatible: `GET {baseURL}/models`, same shape as OpenAI. */
export const openaiCompatibleModelAdapter = (
  baseURL: string,
): AiModelAdapter => ({
  url: () => `${baseURL.replace(TRAILING_SLASHES, "")}/models`,
  headers: bearer,
  parse: parseOpenAiStandard,
})

export { parseGemini, parseOpenAiStandard }
