import { db } from "@inboxos.io/database/client"
import {
  type AIAgentProvider,
  aiAgentProviders,
} from "@inboxos.io/database/partials"
import { AuthType, authValueSchema } from "@inboxos.io/sdk"
import { resolveAiProviderAuth } from "../connection/ai-provider-auth"
import { integrationOpenaiCompatibleService } from "../integration-openai-compatible"
import { assertPublicUrl } from "../net"
import {
  type AiModelAdapter,
  openaiCompatibleModelAdapter,
  providerModelAdapters,
} from "./adapters"
import {
  AiModelCatalogError,
  type ListModelsInput,
  type ListModelsResult,
  type StoredAiModel,
} from "./types"

const FETCH_TIMEOUT_MS = 5000
const MAX_RESPONSE_BYTES = 1_000_000
const CACHE_TTL_MS = 5 * 60 * 1000
const MAX_REDIRECT_HOPS = 3

type CacheEntry = { expiresAt: number; result: ListModelsResult }

/**
 * The process-local TTL cache. Model lists change when a provider ships a new
 * model — minutes of staleness are invisible and a user can always refresh.
 * Nothing is persisted: a catalog listing is never a source of truth.
 */
const cache = new Map<string, CacheEntry>()

const isProvider = (value: string): value is AIAgentProvider =>
  (aiAgentProviders.options as readonly string[]).includes(value)

/** The API key of a provider's connected integration, or null when unconnected. */
export const readProviderApiKey = async (
  workspaceId: string,
  provider: AIAgentProvider,
): Promise<string | null> => {
  const queries = {
    openai: () =>
      db.query.integrationOpenaiModel.findFirst({ where: { workspaceId } }),
    gemini: () =>
      db.query.integrationGeminiModel.findFirst({ where: { workspaceId } }),
    claude: () =>
      db.query.integrationClaudeModel.findFirst({ where: { workspaceId } }),
    deepseek: () =>
      db.query.integrationDeepseekModel.findFirst({ where: { workspaceId } }),
    openrouter: () =>
      db.query.integrationOpenrouterModel.findFirst({ where: { workspaceId } }),
    muse: () =>
      db.query.integrationMuseModel.findFirst({ where: { workspaceId } }),
  } satisfies Record<AIAgentProvider, () => Promise<unknown>>
  const row = (await queries[provider]()) as {
    auth: unknown
    encryptedAuth?: unknown
  } | null
  if (!row) {
    return null
  }
  const auth = await resolveAiProviderAuth({
    provider,
    workspaceId,
    auth: row.auth,
    encryptedAuth: row.encryptedAuth,
  })
  return auth.authType === AuthType.secretText ? auth.secretText : null
}

/**
 * Follows redirects by hand so every hop is re-checked: `assertPublicUrl` on
 * the initial URL alone would let a public host redirect to `169.254.169.254`.
 */
const fetchGuarded = async (
  url: string,
  headers: Record<string, string>,
): Promise<Response> => {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    try {
      await assertPublicUrl(current, "Models endpoint")
    } catch {
      throw new AiModelCatalogError(
        "ssrfBlocked",
        "That endpoint is not allowed.",
      )
    }
    const response = await fetch(current, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) {
        throw new AiModelCatalogError(
          "unsupported",
          "The provider did not list its models.",
        )
      }
      current = new URL(location, current).toString()
      continue
    }
    return response
  }
  throw new AiModelCatalogError(
    "unsupported",
    "The provider redirected too many times.",
  )
}

const fetchModels = async (
  adapter: AiModelAdapter,
  apiKey: string,
  options: { guarded: boolean },
): Promise<StoredAiModel[]> => {
  const url = adapter.url(apiKey)
  const headers = adapter.headers(apiKey)
  let response: Response
  try {
    response = options.guarded
      ? await fetchGuarded(url, headers)
      : await fetch(url, {
          headers,
          redirect: "follow",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
  } catch (error) {
    if (error instanceof AiModelCatalogError) {
      throw error
    }
    throw new AiModelCatalogError(
      "unreachable",
      "The provider could not be reached.",
    )
  }

  if (response.status === 401 || response.status === 403) {
    throw new AiModelCatalogError(
      "unauthorized",
      "The provider rejected the API key.",
    )
  }
  if (!response.ok) {
    throw new AiModelCatalogError(
      "unsupported",
      "The provider did not list its models. Type the model id instead.",
    )
  }
  const declaredLength = Number(response.headers.get("content-length") ?? 0)
  if (declaredLength > MAX_RESPONSE_BYTES) {
    throw new AiModelCatalogError(
      "unsupported",
      "The provider's model list is too large.",
    )
  }
  let body: unknown
  try {
    body = JSON.parse((await response.text()).slice(0, MAX_RESPONSE_BYTES))
  } catch {
    throw new AiModelCatalogError(
      "unsupported",
      "The provider's model list was not JSON.",
    )
  }
  const models = adapter.parse(body)
  if (models.length === 0) {
    throw new AiModelCatalogError(
      "unsupported",
      "The provider returned no models. Type the model id instead.",
    )
  }
  return models
}

/**
 * Lists the models a workspace's provider can serve. Used by the settings
 * picker (one call per "Check") and the public API. A failure is a typed code
 * the caller turns into a message plus a manual model-id input — never a dead
 * end.
 */
class AiModelCatalogService {
  async listModels(
    input: ListModelsInput,
    options?: { skipCache?: boolean },
  ): Promise<ListModelsResult> {
    const cacheKey =
      "provider" in input
        ? `${input.workspaceId}:provider:${input.provider}`
        : `${input.workspaceId}:openaiCompatible:${input.openaiCompatibleIntegrationId}`
    const cached = options?.skipCache ? undefined : cache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result
    }

    const models =
      "provider" in input
        ? await this.listProviderModels(input.workspaceId, input.provider)
        : await this.listOpenaiCompatibleModels(
            input.workspaceId,
            input.openaiCompatibleIntegrationId,
          )

    const result: ListModelsResult = { models, manualAllowed: true }
    cache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      result,
    })
    return result
  }

  private async listProviderModels(
    workspaceId: string,
    provider: string,
  ): Promise<StoredAiModel[]> {
    if (!isProvider(provider)) {
      throw new AiModelCatalogError(
        "unsupported",
        "That provider does not list its models. Type the model id instead.",
      )
    }
    const apiKey = await readProviderApiKey(workspaceId, provider)
    if (!apiKey) {
      throw new AiModelCatalogError(
        "notConnected",
        "Connect this provider first.",
      )
    }
    // Built-in providers have fixed HTTPS endpoints, so only the key is
    // untrusted here — no SSRF surface.
    return await fetchModels(providerModelAdapters[provider], apiKey, {
      guarded: false,
    })
  }

  private async listOpenaiCompatibleModels(
    workspaceId: string,
    integrationId: string,
  ): Promise<StoredAiModel[]> {
    const integration =
      await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
        workspaceId,
        id: integrationId,
      })
    if (!integration) {
      throw new AiModelCatalogError(
        "notConnected",
        "That OpenAI-compatible integration is not connected.",
      )
    }
    if (!integration.enabled) {
      throw new AiModelCatalogError(
        "notConnected",
        "That OpenAI-compatible integration is disabled.",
      )
    }
    const auth = authValueSchema.safeParse(integration.auth)
    if (!auth.success || auth.data.authType !== AuthType.secretText) {
      throw new AiModelCatalogError(
        "unauthorized",
        "The integration has no API key.",
      )
    }
    // The base URL is workspace-supplied: it is re-checked right before every
    // request (and on every redirect hop) against private address space.
    return await fetchModels(
      openaiCompatibleModelAdapter(integration.baseURL),
      auth.data.secretText,
      { guarded: true },
    )
  }
}

export const aiModelCatalogService = new AiModelCatalogService()
export { AiModelCatalogService }
