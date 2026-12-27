import type {
  AIAgentProvider,
  WorkspaceAiModelCapabilities,
} from "@inboxos.io/database/partials"
import type { StoredAiModel } from "./types"

/**
 * Bộ chuyển đổi danh sách `/models` của từng provider về định dạng chung
 * kèm tự động nhận diện thông số năng lực nếu provider có trả về.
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

const asPositiveNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value)
  }
  return
}

const EMBEDDING_ID_RE =
  /(?:^|[/_:-])(?:text-)?embedding|embed(?:der)?|bge-|e5-|gte-/i
const CLASSIFY_ID_RE =
  /decision[-_]?model|system[-_]?one|(?:^|[/_:-])jev[-_]?\d/i

const hasString = (list: unknown[], target: string): boolean =>
  list.some((item) => typeof item === "string" && item.toLowerCase() === target)

const detectOpenAiCapabilities = (
  entry: Record<string, unknown>,
  id: string,
): WorkspaceAiModelCapabilities | undefined => {
  const topProvider = asRecord(entry.top_provider)
  const architecture = asRecord(entry.architecture)
  const caps = asRecord(entry.capabilities)
  const inputModalities = asArray(architecture?.input_modalities)
  const outputModalities = asArray(architecture?.output_modalities)
  const supportedParams = asArray(entry.supported_parameters)
  const modality =
    typeof architecture?.modality === "string"
      ? architecture.modality.toLowerCase()
      : ""

  const contextWindow =
    asPositiveNumber(entry.context_length) ??
    asPositiveNumber(entry.context_window) ??
    asPositiveNumber(entry.max_context_length) ??
    asPositiveNumber(topProvider?.context_length)

  const maxOutputTokens =
    asPositiveNumber(entry.max_output_tokens) ??
    asPositiveNumber(entry.max_completion_tokens) ??
    asPositiveNumber(topProvider?.max_completion_tokens)

  const supportsVision =
    hasString(inputModalities, "image") ||
    modality.includes("image->") ||
    modality.includes("+image") ||
    caps?.vision === true ||
    entry.supports_vision === true
      ? true
      : undefined

  const supportsTools =
    hasString(supportedParams, "tools") ||
    hasString(supportedParams, "tool_choice") ||
    caps?.tools === true ||
    entry.supports_tools === true ||
    entry.supports_function_calling === true
      ? true
      : undefined

  const supportsJsonMode =
    hasString(supportedParams, "response_format") ||
    hasString(supportedParams, "structured_outputs") ||
    caps?.json_mode === true ||
    entry.supports_json_mode === true
      ? true
      : undefined

  const isEmbedding =
    hasString(outputModalities, "embedding") ||
    modality.includes("embedding") ||
    entry.type === "embedding" ||
    EMBEDDING_ID_RE.test(id)

  const isClassify =
    !isEmbedding &&
    (entry.kind === "systemone" ||
      entry.type === "systemone" ||
      CLASSIFY_ID_RE.test(id))

  const result: WorkspaceAiModelCapabilities = {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(supportsVision ? { supportsVision } : {}),
    ...(supportsTools ? { supportsTools } : {}),
    ...(supportsJsonMode ? { supportsJsonMode } : {}),
    ...(isEmbedding ? { role: "embedding" as const } : {}),
    ...(isClassify ? { role: "classify" as const } : {}),
  }

  return Object.keys(result).length > 0 ? result : undefined
}

const detectGeminiCapabilities = (
  entry: Record<string, unknown>,
  methods: unknown[],
  id: string,
): WorkspaceAiModelCapabilities | undefined => {
  const contextWindow = asPositiveNumber(entry.inputTokenLimit)
  const maxOutputTokens = asPositiveNumber(entry.outputTokenLimit)
  const canGenerate = methods.includes("generateContent")
  const canEmbed = methods.includes("embedContent")
  const isEmbedding = (canEmbed && !canGenerate) || EMBEDDING_ID_RE.test(id)

  const result: WorkspaceAiModelCapabilities = {
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(isEmbedding ? { role: "embedding" as const } : {}),
  }

  return Object.keys(result).length > 0 ? result : undefined
}

/** Chuẩn OpenAI: `{ data: [{ id, ... }] }`. */
const parseOpenAiStandard = (body: unknown): StoredAiModel[] => {
  const data = asRecord(body)?.data
  return asArray(data)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => {
      const id = typeof entry.id === "string" ? entry.id : ""
      return {
        id,
        label: typeof entry.name === "string" ? entry.name : undefined,
        capabilities: id ? detectOpenAiCapabilities(entry, id) : undefined,
      }
    })
    .filter((model) => model.id.length > 0)
}

/** Chuẩn Gemini: `{ models: [{ name: "models/gemini-2.5-pro", ... }] }`. */
const parseGemini = (body: unknown): StoredAiModel[] => {
  const models = asRecord(body)?.models
  return asArray(models)
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .filter((entry) => {
      const methods = asArray(entry.supportedGenerationMethods)
      return (
        methods.length === 0 ||
        methods.includes("generateContent") ||
        methods.includes("embedContent")
      )
    })
    .map((entry) => {
      const name = typeof entry.name === "string" ? entry.name : ""
      const id = name.replace(GEMINI_MODEL_PREFIX, "")
      const methods = asArray(entry.supportedGenerationMethods)
      return {
        id,
        label:
          typeof entry.displayName === "string" ? entry.displayName : undefined,
        capabilities: id
          ? detectGeminiCapabilities(entry, methods, id)
          : undefined,
      }
    })
    .filter((model) => model.id.length > 0)
}

const bearer = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` })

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
const GEMINI_MODEL_PREFIX = /^models\//

/** Chuẩn OpenAI-compatible: `GET {baseURL}/models`. */
export const openaiCompatibleModelAdapter = (
  baseURL: string,
): AiModelAdapter => ({
  url: () => `${baseURL.replace(TRAILING_SLASHES, "")}/models`,
  headers: bearer,
  parse: parseOpenAiStandard,
})

export { parseGemini, parseOpenAiStandard }
