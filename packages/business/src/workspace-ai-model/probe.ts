import type { WorkspaceAiModelProvider } from "@inboxos.io/database/partials"
import { assertPublicUrl } from "../net"
import type { WorkspaceAiModelTestStatus } from "./types"

const PROBE_TIMEOUT_MS = 10_000
const MAX_ERROR_MESSAGE_LENGTH = 160
const WHITESPACE_REGEX = /\s+/g
const SYSTEM_ONE_MODEL_ID_REGEX =
  /decision[-_]?model|system[-_]?one|(?:^|[/_:-])jev[-_]?\d/i
const MODEL_PROTOCOL_UNSUPPORTED_REGEX = /ModelProtocolUnsupported/i
const SYSTEM_ONE_RETRY_ERROR_REGEX =
  /protocol|criteria|options|unsupported|invalid/i
const MAX_TOKENS_ERROR_REGEX = /max_tokens|max_completion_tokens/i

const OPENAI_STYLE_BASE_URLS: Partial<
  Record<WorkspaceAiModelProvider, string>
> = {
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  muse: "https://api.meta.ai/v1",
}

export type ModelProbeTarget = {
  provider: WorkspaceAiModelProvider
  modelId: string
  apiKey: string
  baseURL?: string
  isEmbedding: boolean
  isClassify?: boolean
}

export type ModelProbeOutcome = {
  status: WorkspaceAiModelTestStatus
  latencyMs: number
  dimensions?: number
  message?: string
}

function classifyHttpStatus(httpStatus: number): WorkspaceAiModelTestStatus {
  if (httpStatus === 401 || httpStatus === 403) {
    return "invalidKey"
  }
  if (httpStatus === 404) {
    return "modelNotFound"
  }
  return "unreachable"
}

function normalizeBaseUrl(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url
}

async function readUpstreamErrorMessage(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}`
  try {
    const raw = await response.text()
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw) as {
      error?: { message?: unknown } | string
      message?: unknown
    }
    let detail = ""
    if (typeof parsed?.error === "string") {
      detail = parsed.error
    } else if (typeof parsed?.error?.message === "string") {
      detail = parsed.error.message
    } else if (typeof parsed?.message === "string") {
      detail = parsed.message
    }
    const cleaned = detail.replace(WHITESPACE_REGEX, " ").trim()
    if (!cleaned) {
      return fallback
    }
    return `${fallback}: ${cleaned.slice(0, MAX_ERROR_MESSAGE_LENGTH)}`
  } catch {
    return fallback
  }
}

/**
 * Gửi một request kiểm tra tối thiểu tới đúng model (completion hoặc embedding)
 * để xác minh model hoạt động thật và đo độ trễ.
 */
export async function probeWorkspaceAiModel(
  target: ModelProbeTarget,
): Promise<ModelProbeOutcome> {
  const startedAt = Date.now()
  const elapsed = () => Math.max(1, Date.now() - startedAt)

  try {
    if (target.provider === "openaiCompatible") {
      if (!target.baseURL) {
        return {
          status: "unsupported",
          latencyMs: elapsed(),
          message: "Missing base URL.",
        }
      }
      await assertPublicUrl(target.baseURL, "Model probe endpoint")
    }

    if (target.isEmbedding) {
      return await probeEmbeddingModel(target, elapsed)
    }
    if (target.isClassify || SYSTEM_ONE_MODEL_ID_REGEX.test(target.modelId)) {
      const systemOneResult = await probeSystemOneModel(target, elapsed)
      if (systemOneResult !== null) {
        return systemOneResult
      }
    }
    const chatResult = await probeChatModel(target, elapsed)
    if (
      chatResult.status === "unreachable" &&
      chatResult.message &&
      MODEL_PROTOCOL_UNSUPPORTED_REGEX.test(chatResult.message)
    ) {
      const systemOneFallback = await probeSystemOneModel(target, elapsed)
      if (systemOneFallback !== null) {
        return systemOneFallback
      }
    }
    return chatResult
  } catch {
    return {
      status: "unreachable",
      latencyMs: elapsed(),
    }
  }
}

async function probeSystemOneModel(
  target: ModelProbeTarget,
  elapsed: () => number,
): Promise<ModelProbeOutcome | null> {
  if (target.provider !== "openaiCompatible" || !target.baseURL) {
    return null
  }
  const baseURL = normalizeBaseUrl(target.baseURL)
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${target.apiKey}`,
  }
  const send = (body: Record<string, unknown>) =>
    fetch(`${baseURL}/systemone`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })

  let response = await send({
    model: target.modelId,
    state: { currentMessage: "Decision connection probe" },
    questions: {
      choice_test: {
        key: "choice_test",
        label: "Choice",
        type: "choice",
        instructions: "Classify the test input.",
        options: [
          { label: "One", value: "one", description: "First test choice." },
          { label: "Two", value: "two", description: "Second test choice." },
        ],
      },
    },
  })
  if (response.status === 404 || response.status === 405) {
    return null
  }
  if (response.status === 400 || response.status === 422) {
    const firstMessage = await readUpstreamErrorMessage(response)
    if (SYSTEM_ONE_RETRY_ERROR_REGEX.test(firstMessage)) {
      response = await send({
        model: target.modelId,
        state: { currentMessage: "Decision connection probe" },
        questions: {
          choice_test: {
            key: "choice_test",
            label: "Choice",
            type: "choice",
            instructions: "Classify the test input.",
            criteria: {
              one: "First test choice.",
              two: "Second test choice.",
            },
          },
        },
      })
    } else {
      return {
        status: classifyHttpStatus(response.status),
        latencyMs: elapsed(),
        message: firstMessage,
      }
    }
  }
  return response.ok
    ? { status: "ok", latencyMs: elapsed() }
    : {
        status: classifyHttpStatus(response.status),
        latencyMs: elapsed(),
        message: await readUpstreamErrorMessage(response),
      }
}

async function probeEmbeddingModel(
  target: ModelProbeTarget,
  elapsed: () => number,
): Promise<ModelProbeOutcome> {
  if (
    target.provider === "claude" ||
    target.provider === "deepseek" ||
    target.provider === "muse"
  ) {
    return {
      status: "unsupported",
      latencyMs: elapsed(),
      message: `${target.provider} does not support embedding models.`,
    }
  }

  if (target.provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.modelId)}:embedContent?key=${encodeURIComponent(target.apiKey)}`
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: { parts: [{ text: "ping" }] },
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!response.ok) {
      return {
        status: classifyHttpStatus(response.status),
        latencyMs: elapsed(),
        message: await readUpstreamErrorMessage(response),
      }
    }
    const payload = (await response.json().catch(() => null)) as {
      embedding?: { values?: unknown[] }
    } | null
    const dimensions = Array.isArray(payload?.embedding?.values)
      ? payload.embedding.values.length
      : undefined
    return {
      status: "ok",
      latencyMs: elapsed(),
      dimensions,
    }
  }

  const baseURL = normalizeBaseUrl(
    target.provider === "openaiCompatible"
      ? (target.baseURL as string)
      : (OPENAI_STYLE_BASE_URLS[target.provider] as string),
  )
  const response = await fetch(`${baseURL}/embeddings`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${target.apiKey}`,
    },
    body: JSON.stringify({
      model: target.modelId,
      input: "ping",
    }),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  })
  if (!response.ok) {
    return {
      status: classifyHttpStatus(response.status),
      latencyMs: elapsed(),
      message: await readUpstreamErrorMessage(response),
    }
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: Array<{ embedding?: unknown[] }>
  } | null
  const dimensions = Array.isArray(payload?.data?.[0]?.embedding)
    ? payload.data[0].embedding.length
    : undefined
  return {
    status: "ok",
    latencyMs: elapsed(),
    dimensions,
  }
}

async function probeChatModel(
  target: ModelProbeTarget,
  elapsed: () => number,
): Promise<ModelProbeOutcome> {
  if (target.provider === "claude") {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": target.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: target.modelId,
        max_tokens: 16,
        messages: [{ role: "user", content: "hi" }],
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    return response.ok
      ? { status: "ok", latencyMs: elapsed() }
      : {
          status: classifyHttpStatus(response.status),
          latencyMs: elapsed(),
          message: await readUpstreamErrorMessage(response),
        }
  }

  if (target.provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.modelId)}:generateContent?key=${encodeURIComponent(target.apiKey)}`
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "hi" }] }],
        generationConfig: { maxOutputTokens: 16 },
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    return response.ok
      ? { status: "ok", latencyMs: elapsed() }
      : {
          status: classifyHttpStatus(response.status),
          latencyMs: elapsed(),
          message: await readUpstreamErrorMessage(response),
        }
  }

  const baseURL = normalizeBaseUrl(
    target.provider === "openaiCompatible"
      ? (target.baseURL as string)
      : (OPENAI_STYLE_BASE_URLS[target.provider] as string),
  )
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${target.apiKey}`,
  }
  const send = (body: Record<string, unknown>) =>
    fetch(`${baseURL}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })

  let response = await send({
    model: target.modelId,
    max_tokens: 16,
    messages: [{ role: "user", content: "hi" }],
  })
  if (response.status === 400 || response.status === 422) {
    const firstMessage = await readUpstreamErrorMessage(response)
    if (MAX_TOKENS_ERROR_REGEX.test(firstMessage)) {
      response = await send({
        model: target.modelId,
        max_completion_tokens: 16,
        messages: [{ role: "user", content: "hi" }],
      })
    } else {
      return {
        status: classifyHttpStatus(response.status),
        latencyMs: elapsed(),
        message: firstMessage,
      }
    }
  }
  return response.ok
    ? { status: "ok", latencyMs: elapsed() }
    : {
        status: classifyHttpStatus(response.status),
        latencyMs: elapsed(),
        message: await readUpstreamErrorMessage(response),
      }
}
