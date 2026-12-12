import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { MockCatalogError } = vi.hoisted(() => {
  class MockCatalogError extends Error {
    readonly code: string

    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
  return { MockCatalogError }
})

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  readProviderApiKey: vi.fn(),
  verifyAiProviderApiKey: vi.fn(),
  listModels: vi.fn(),
  findIntegration: vi.fn(),
  findOpenaiCompatible: vi.fn(),
}))

vi.mock("@inboxos.io/redis", () => ({
  distributedStore: {
    getAll: mocks.getAll,
    put: mocks.put,
    delete: mocks.delete,
  },
}))

vi.mock("@inboxos.io/database/client", () => ({
  db: {
    query: {
      integrationModel: { findMany: mocks.findIntegration },
      integrationOpenaiCompatibleModel: {
        findMany: mocks.findOpenaiCompatible,
      },
    },
  },
}))

vi.mock("../../ai-model-catalog/service", () => ({
  readProviderApiKey: mocks.readProviderApiKey,
  aiModelCatalogService: { listModels: mocks.listModels },
}))

vi.mock("../../ai-model-catalog/types", () => ({
  AiModelCatalogError: MockCatalogError,
}))

vi.mock("../../integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verifyAiProviderApiKey,
}))

vi.mock("../../logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { AiProviderHealthService } = await import("../service")
const { providerHealthKey } = await import("../rules")

const NOW = 1_700_000_000_000
const HEALTH_KEY = providerHealthKey("ws-1", "openai")
const GEMINI_KEY = providerHealthKey("ws-1", "gemini")
const COMPATIBLE_KEY = providerHealthKey("ws-1", "openaiCompatible:int-1")

const openai = (model: string) => ({ provider: "openai" as const, model })
const gemini = (model: string) => ({ provider: "gemini" as const, model })

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  mocks.getAll.mockResolvedValue({})
  mocks.readProviderApiKey.mockResolvedValue("stored-key")
  mocks.verifyAiProviderApiKey.mockResolvedValue("valid")
  mocks.listModels.mockResolvedValue({ models: [], manualAllowed: true })
  mocks.findIntegration.mockResolvedValue([])
  mocks.findOpenaiCompatible.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
})

describe("filterUsable", () => {
  test("every provider stays in the chain while none is excluded", async () => {
    const providers = [openai("gpt-5"), gemini("gemini-2.5-pro")]

    await expect(
      new AiProviderHealthService().filterUsable({
        workspaceId: "ws-1",
        providers,
      }),
    ).resolves.toEqual(providers)
  })

  test("a provider whose key was rejected is skipped", async () => {
    mocks.getAll.mockResolvedValue({
      [HEALTH_KEY]: {
        kind: "invalidKey",
        reason: "invalid_api_key",
        since: NOW,
        failures: 3,
      },
    })

    await expect(
      new AiProviderHealthService().filterUsable({
        workspaceId: "ws-1",
        providers: [openai("gpt-5"), gemini("gemini-2.5-pro")],
      }),
    ).resolves.toEqual([gemini("gemini-2.5-pro")])
  })

  test("when every provider is excluded the first configured one is still tried", async () => {
    mocks.getAll.mockResolvedValue({
      [HEALTH_KEY]: {
        kind: "invalidKey",
        reason: "invalid_api_key",
        since: NOW,
        failures: 3,
      },
      [GEMINI_KEY]: {
        kind: "invalidKey",
        reason: "invalid_api_key",
        since: NOW,
        failures: 3,
      },
    })

    await expect(
      new AiProviderHealthService().filterUsable({
        workspaceId: "ws-1",
        providers: [openai("gpt-5"), gemini("gemini-2.5-pro")],
      }),
    ).resolves.toEqual([openai("gpt-5")])
  })

  test("a Redis failure keeps the whole chain", async () => {
    mocks.getAll.mockRejectedValue(new Error("redis down"))
    const providers = [openai("gpt-5"), gemini("gemini-2.5-pro")]

    await expect(
      new AiProviderHealthService().filterUsable({
        workspaceId: "ws-1",
        providers,
      }),
    ).resolves.toEqual(providers)
  })
})

describe("recordFailure", () => {
  test("a rejected key is stored permanently with no TTL", async () => {
    await new AiProviderHealthService().recordFailure({
      workspaceId: "ws-1",
      providerKey: "openai",
      reason: "invalid_api_key",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      HEALTH_KEY,
      expect.objectContaining({ kind: "invalidKey", failures: 3 }),
      undefined,
    )
  })

  test("the third transient failure stores a 10-minute exclusion", async () => {
    mocks.getAll.mockResolvedValue({
      [HEALTH_KEY]: {
        kind: "temporary",
        reason: "http_500",
        since: NOW - 1000,
        failures: 2,
      },
    })

    await new AiProviderHealthService().recordFailure({
      workspaceId: "ws-1",
      providerKey: "openai",
      reason: "http_503",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      HEALTH_KEY,
      expect.objectContaining({ kind: "temporary", failures: 3 }),
      600,
    )
  })

  test("the first transient failure only counts", async () => {
    await new AiProviderHealthService().recordFailure({
      workspaceId: "ws-1",
      providerKey: "openai",
      reason: "http_429",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      HEALTH_KEY,
      expect.objectContaining({ kind: "temporary", failures: 1 }),
      900,
    )
  })

  test("an error unrelated to the provider changes nothing", async () => {
    await new AiProviderHealthService().recordFailure({
      workspaceId: "ws-1",
      providerKey: "openai",
      reason: "context_length",
    })

    expect(mocks.put).not.toHaveBeenCalled()
  })
})

describe("recordSuccess and clear", () => {
  test("a successful call deletes the recorded failure", async () => {
    await new AiProviderHealthService().recordSuccess({
      workspaceId: "ws-1",
      providerKey: "openai",
    })

    expect(mocks.delete).toHaveBeenCalledWith(HEALTH_KEY)
  })

  test("saving the connection deletes the recorded failure", async () => {
    await new AiProviderHealthService().clear({
      workspaceId: "ws-1",
      providerKey: "openai",
    })

    expect(mocks.delete).toHaveBeenCalledWith(HEALTH_KEY)
  })
})

describe("testConnection", () => {
  test("a valid built-in provider clears its state", async () => {
    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      provider: "openai",
    })

    expect(mocks.verifyAiProviderApiKey).toHaveBeenCalledWith(
      "openai",
      "stored-key",
    )
    expect(mocks.delete).toHaveBeenCalledWith(HEALTH_KEY)
    expect(result).toEqual({ status: "ok", provider: "openai" })
  })

  test("a provider that is not connected is reported without touching state", async () => {
    mocks.readProviderApiKey.mockResolvedValue(null)

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      provider: "openai",
    })

    expect(mocks.verifyAiProviderApiKey).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(result).toEqual({ status: "notConnected", provider: "openai" })
  })

  test("a rejected key records a permanent failure", async () => {
    mocks.verifyAiProviderApiKey.mockResolvedValue("invalid")

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      provider: "openai",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      HEALTH_KEY,
      expect.objectContaining({ kind: "invalidKey" }),
      undefined,
    )
    expect(result).toEqual({ status: "invalidKey", provider: "openai" })
  })

  test("an inconclusive probe records a temporary failure", async () => {
    mocks.verifyAiProviderApiKey.mockResolvedValue("unknown")

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      provider: "openai",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      HEALTH_KEY,
      expect.objectContaining({ reason: "transport_timeout", failures: 1 }),
      900,
    )
    expect(result).toEqual({ status: "unreachable", provider: "openai" })
  })

  test("a reachable OpenAI-compatible connection bypasses the model cache", async () => {
    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(mocks.listModels).toHaveBeenCalledWith(
      { workspaceId: "ws-1", openaiCompatibleIntegrationId: "int-1" },
      { skipCache: true },
    )
    expect(mocks.delete).toHaveBeenCalledWith(COMPATIBLE_KEY)
    expect(result).toEqual({
      status: "ok",
      provider: "openaiCompatible",
      integrationId: "int-1",
    })
  })

  test("a rejected OpenAI-compatible key is permanent", async () => {
    mocks.listModels.mockRejectedValue(
      new MockCatalogError("unauthorized", "rejected"),
    )

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      COMPATIBLE_KEY,
      expect.objectContaining({ kind: "invalidKey" }),
      undefined,
    )
    expect(result).toMatchObject({ status: "invalidKey" })
  })

  test("an unknown OpenAI-compatible integration changes nothing", async () => {
    mocks.listModels.mockRejectedValue(
      new MockCatalogError("notConnected", "not connected"),
    )

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(mocks.put).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: "notConnected" })
  })

  test("an unreachable OpenAI-compatible endpoint is temporary", async () => {
    mocks.listModels.mockRejectedValue(
      new MockCatalogError("unreachable", "unreachable"),
    )

    const result = await new AiProviderHealthService().testConnection({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })

    expect(mocks.put).toHaveBeenCalledWith(
      COMPATIBLE_KEY,
      expect.objectContaining({ reason: "transport_timeout" }),
      900,
    )
    expect(result).toMatchObject({ status: "unreachable" })
  })
})

describe("getOverview", () => {
  test("reports every configured provider and warns when one is left", async () => {
    mocks.findIntegration.mockResolvedValue([
      { integrationType: "openai" },
      { integrationType: "gemini" },
    ])
    mocks.getAll.mockResolvedValue({
      [HEALTH_KEY]: {
        kind: "invalidKey",
        reason: "invalid_api_key",
        since: NOW,
        failures: 3,
      },
    })

    const overview = await new AiProviderHealthService().getOverview({
      workspaceId: "ws-1",
    })

    expect(overview.usableCount).toBe(1)
    expect(overview.warning).toBe(true)
    expect(overview.providers).toEqual([
      expect.objectContaining({
        provider: "openai",
        state: "invalidKey",
        usable: false,
        reason: "invalid_api_key",
      }),
      expect.objectContaining({
        provider: "gemini",
        state: "healthy",
        usable: true,
      }),
    ])
  })

  test("lists each OpenAI-compatible connection separately", async () => {
    mocks.findOpenaiCompatible.mockResolvedValue([
      { id: "int-1", name: "Local llama" },
    ])

    const overview = await new AiProviderHealthService().getOverview({
      workspaceId: "ws-1",
    })

    expect(overview.providers).toEqual([
      expect.objectContaining({
        provider: "openaiCompatible",
        integrationId: "int-1",
        name: "Local llama",
        state: "healthy",
      }),
    ])
    expect(overview.warning).toBe(true)
  })

  test("no configured provider means no warning", async () => {
    const overview = await new AiProviderHealthService().getOverview({
      workspaceId: "ws-1",
    })

    expect(overview).toEqual({ providers: [], usableCount: 0, warning: false })
  })
})
