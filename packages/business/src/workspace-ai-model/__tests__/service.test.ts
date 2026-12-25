import { beforeEach, describe, expect, it, vi } from "vitest"

const repositoryMock = vi.hoisted(() => ({
  findById: vi.fn(),
  listByWorkspace: vi.fn(),
  upsertImportedBatch: vi.fn(),
  upsertCustom: vi.fn(),
  setEnabled: vi.fn(),
  remove: vi.fn(),
  removeByProvider: vi.fn(),
}))

const readProviderApiKeyMock = vi.hoisted(() => vi.fn())
const probeMock = vi.hoisted(() => vi.fn())

vi.mock("@inboxos.io/database/client", () => ({
  db: {},
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  workspaceAiModelRepository: repositoryMock,
}))

vi.mock("../../ai-model-catalog/service", () => ({
  readProviderApiKey: readProviderApiKeyMock,
}))

vi.mock("../probe", () => ({
  probeWorkspaceAiModel: probeMock,
}))

import { workspaceAiModelService } from "../service"

const INTEGRATION_ID_ERROR_REGEX = /integrationId/i
const NOT_FOUND_ERROR_REGEX = /not found/i

describe("workspaceAiModelService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("lists models scoped by workspace and filters", async () => {
    repositoryMock.listByWorkspace.mockResolvedValue([])

    await workspaceAiModelService.list({
      workspaceId: "ws-1",
      provider: "openai",
      enabledOnly: true,
    })

    expect(repositoryMock.listByWorkspace).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        provider: "openai",
        integrationId: undefined,
        enabledOnly: true,
      },
      {},
    )
  })

  it("deduplicates imported models and strips integrationId for built-in providers", async () => {
    repositoryMock.upsertImportedBatch.mockResolvedValue([])

    await workspaceAiModelService.importModels({
      workspaceId: "ws-1",
      provider: "openai",
      integrationId: "should-be-ignored",
      models: [
        { modelId: "gpt-4o-mini", label: "GPT-4o mini" },
        { modelId: "gpt-4o-mini", label: "GPT-4o Mini Updated" },
      ],
    })

    expect(repositoryMock.upsertImportedBatch).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        provider: "openai",
        integrationId: null,
        models: [
          {
            modelId: "gpt-4o-mini",
            label: "GPT-4o Mini Updated",
            capabilities: undefined,
          },
        ],
      },
      {},
    )
  })

  it("requires integrationId for openaiCompatible imports", async () => {
    await expect(
      workspaceAiModelService.importModels({
        workspaceId: "ws-1",
        provider: "openaiCompatible",
        models: [{ modelId: "custom-1" }],
      }),
    ).rejects.toThrow(INTEGRATION_ID_ERROR_REGEX)
  })

  it("throws not found when toggling a missing model", async () => {
    repositoryMock.setEnabled.mockResolvedValue(null)

    await expect(
      workspaceAiModelService.toggleModel({
        workspaceId: "ws-1",
        id: "missing",
        enabled: false,
      }),
    ).rejects.toThrow(NOT_FOUND_ERROR_REGEX)
  })

  it("removes models by provider for disconnect cleanup", async () => {
    repositoryMock.removeByProvider.mockResolvedValue(3)

    const removed = await workspaceAiModelService.removeByProvider({
      workspaceId: "ws-1",
      provider: "openaiCompatible",
      integrationId: "int-1",
    })

    expect(removed).toBe(3)
    expect(repositoryMock.removeByProvider).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        provider: "openaiCompatible",
        integrationId: "int-1",
      },
      {},
    )
  })

  it("tests an embedding model via probeWorkspaceAiModel with isEmbedding=true", async () => {
    repositoryMock.findById.mockResolvedValue({
      id: "m-1",
      workspaceId: "ws-1",
      provider: "openai",
      integrationId: null,
      modelId: "text-embedding-3-small",
      label: "Embedding 3 Small",
      source: "custom",
      enabled: true,
      capabilities: { role: "embedding" },
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    readProviderApiKeyMock.mockResolvedValue("sk-test")
    probeMock.mockResolvedValue({
      status: "ok",
      latencyMs: 120,
      dimensions: 1536,
    })

    const result = await workspaceAiModelService.testModel({
      workspaceId: "ws-1",
      id: "m-1",
    })

    expect(probeMock).toHaveBeenCalledWith({
      provider: "openai",
      modelId: "text-embedding-3-small",
      apiKey: "sk-test",
      baseURL: undefined,
      isEmbedding: true,
      isClassify: false,
    })
    expect(result.status).toBe("ok")
    expect(result.dimensions).toBe(1536)
  })
})
