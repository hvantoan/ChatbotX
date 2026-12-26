import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findOpenai: vi.fn(),
  findGemini: vi.fn(),
  findClaude: vi.fn(),
  findDeepseek: vi.fn(),
  findOpenrouter: vi.fn(),
  findMuse: vi.fn(),
  resolveAuth: vi.fn(),
  findOpenaiCompatible: vi.fn(),
  assertPublicUrl: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => ({
  db: {
    query: {
      integrationOpenaiModel: { findFirst: mocks.findOpenai },
      integrationGeminiModel: { findFirst: mocks.findGemini },
      integrationClaudeModel: { findFirst: mocks.findClaude },
      integrationDeepseekModel: { findFirst: mocks.findDeepseek },
      integrationOpenrouterModel: { findFirst: mocks.findOpenrouter },
      integrationMuseModel: { findFirst: mocks.findMuse },
    },
  },
}))

vi.mock("../../connection/ai-provider-auth", () => ({
  resolveAiProviderAuth: mocks.resolveAuth,
}))

vi.mock("../../net", () => ({
  assertPublicUrl: mocks.assertPublicUrl,
}))

vi.mock("../../integration-openai-compatible", () => ({
  integrationOpenaiCompatibleService: {
    findByWorkspaceIdAndId: mocks.findOpenaiCompatible,
  },
}))

const { AiModelCatalogService } = await import("../service")

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })

const request = () => {
  const fetchMock = vi.fn()
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

describe("AiModelCatalogService", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.resolveAuth.mockResolvedValue({
      authType: "secretText",
      secretText: "provider-key",
    })
    mocks.assertPublicUrl.mockResolvedValue(undefined)
  })

  test("lists an OpenAI-standard provider's models", async () => {
    mocks.findOpenai.mockResolvedValue({ auth: {}, encryptedAuth: null })
    const fetchMock = request()
    fetchMock.mockResolvedValue(
      jsonResponse({ data: [{ id: "gpt-5" }, { id: "gpt-5-mini" }] }),
    )

    const result = await new AiModelCatalogService().listModels({
      workspaceId: "ws-1",
      provider: "openai",
    })

    expect(result).toEqual({
      models: [
        { id: "gpt-5", label: undefined },
        { id: "gpt-5-mini", label: undefined },
      ],
      manualAllowed: true,
    })
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer provider-key" },
      }),
    )
    expect(mocks.assertPublicUrl).not.toHaveBeenCalled()
  })

  test("Gemini includes embedding models tagged with role embedding", async () => {
    mocks.findGemini.mockResolvedValue({ auth: {}, encryptedAuth: null })
    request().mockResolvedValue(
      jsonResponse({
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/text-embedding-004",
            supportedGenerationMethods: ["embedContent"],
          },
          {
            name: "models/unsupported-model",
            supportedGenerationMethods: ["countTokens"],
          },
        ],
      }),
    )

    const result = await new AiModelCatalogService().listModels({
      workspaceId: "ws-1",
      provider: "gemini",
    })

    expect(result.models).toEqual([
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      {
        id: "text-embedding-004",
        label: undefined,
        capabilities: { role: "embedding" },
      },
    ])
  })

  test("a rejected key maps to unauthorized without echoing the body", async () => {
    mocks.findClaude.mockResolvedValue({ auth: {}, encryptedAuth: null })
    request().mockResolvedValue(
      jsonResponse({ error: { message: "invalid x-api-key sk-ant-123" } }, 401),
    )

    await expect(
      new AiModelCatalogService().listModels({
        workspaceId: "ws-1",
        provider: "claude",
      }),
    ).rejects.toMatchObject({
      code: "unauthorized",
      message: "The provider rejected the API key.",
    })
  })

  test("a network failure maps to unreachable", async () => {
    mocks.findDeepseek.mockResolvedValue({ auth: {}, encryptedAuth: null })
    request().mockRejectedValue(new Error("connect ETIMEDOUT"))

    await expect(
      new AiModelCatalogService().listModels({
        workspaceId: "ws-1",
        provider: "deepseek",
      }),
    ).rejects.toMatchObject({ code: "unreachable" })
  })

  test("an unconnected provider never reaches the network", async () => {
    mocks.findMuse.mockResolvedValue(null)
    const fetchMock = request()

    await expect(
      new AiModelCatalogService().listModels({
        workspaceId: "ws-1",
        provider: "muse",
      }),
    ).rejects.toMatchObject({ code: "notConnected" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("a private OpenAI-compatible base URL is blocked before any request", async () => {
    mocks.findOpenaiCompatible.mockResolvedValue({
      id: "int-1",
      enabled: true,
      baseURL: "http://127.0.0.1:8080/v1",
      auth: { authType: "secretText", secretText: "sk-local" },
    })
    mocks.assertPublicUrl.mockRejectedValue(
      new Error("[ssrf-guard] Models endpoint is not allowed"),
    )
    const fetchMock = request()

    await expect(
      new AiModelCatalogService().listModels({
        workspaceId: "ws-1",
        openaiCompatibleIntegrationId: "int-1",
      }),
    ).rejects.toMatchObject({ code: "ssrfBlocked" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test("an OpenAI-compatible endpoint is re-checked and its models parsed", async () => {
    mocks.findOpenaiCompatible.mockResolvedValue({
      id: "int-2",
      enabled: true,
      baseURL: "https://llm.example.com/v1/",
      auth: { authType: "secretText", secretText: "sk-public" },
    })
    const fetchMock = request()
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: "llama-3" }] }))

    const result = await new AiModelCatalogService().listModels({
      workspaceId: "ws-1",
      openaiCompatibleIntegrationId: "int-2",
    })

    expect(result.models).toEqual([{ id: "llama-3", label: undefined }])
    expect(mocks.assertPublicUrl).toHaveBeenCalledWith(
      "https://llm.example.com/v1/models",
      "Models endpoint",
    )
  })
})
