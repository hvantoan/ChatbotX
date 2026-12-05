import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  loggerWarn: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  vectorSearch: vi.fn(),
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  createAiFileEmbeddingRepository: () => ({
    vectorSearch: mocks.vectorSearch,
  }),
}))
vi.mock("ai", () => ({ embed: mocks.embed }))
vi.mock("../src/server/embedding-model", () => ({
  resolveEmbeddingModel: mocks.resolveEmbeddingModel,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.loggerWarn, info: vi.fn(), error: vi.fn() },
}))

const { performFileSearch, searchKnowledgeChunks } = await import(
  "../src/server/knowledge-base"
)

const SIMILARITY_ENV = "OPENAI_COMPATIBLE_EMBEDDING_SIMILARITY_THRESHOLD"
const originalSimilarityEnv = process.env[SIMILARITY_ENV]

const setSimilarityEnv = (value: string) => {
  process.env[SIMILARITY_ENV] = value
}

const clearSimilarityEnv = () => {
  delete process.env[SIMILARITY_ENV]
}

const config = {
  workspaceId: "workspace-1",
  selectedFileIds: ["1", "2"],
  maxResults: 5,
}

const row = (id: string, similarity: number | string) => ({
  id,
  content: `content ${id}`,
  aiFileId: "1",
  similarity,
})

beforeEach(() => {
  vi.clearAllMocks()
  clearSimilarityEnv()
  mocks.resolveEmbeddingModel.mockResolvedValue({
    model: {},
    modelId: "text-embedding-ada-002",
    provider: "openai",
  })
  mocks.embed.mockResolvedValue({ embedding: [0.1, 0.2] })
})

afterEach(() => {
  if (originalSimilarityEnv === undefined) {
    clearSimilarityEnv()
    return
  }
  setSimilarityEnv(originalSimilarityEnv)
})

describe("searchKnowledgeChunks", () => {
  test("keeps below-threshold chunks and ranks them, with > not >= at the threshold", async () => {
    mocks.vectorSearch.mockResolvedValue([
      row("a", 0.9),
      row("b", "0.4"),
      row("c", 0.2),
    ])

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(
      result.matches.map((match) => [
        match.id,
        match.rank,
        match.passedThreshold,
      ]),
    ).toEqual([
      ["a", 1, true],
      ["b", 2, false],
      ["c", 3, false],
    ])
    expect(result.appliedConfig).toEqual({
      provider: "openai",
      modelId: "text-embedding-ada-002",
      similarityThreshold: 0.4,
      limit: 5,
    })
    expect(mocks.vectorSearch).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      fileIds: ["1", "2"],
      queryVector: [0.1, 0.2],
      limit: 5,
    })
  })

  test.each([
    ["openai", 0.4],
    ["gemini", 0.55],
    ["openaiCompatible", 0.4],
  ] as const)("applies the %s default of %s when nothing is configured", async (provider, threshold) => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "model",
      provider,
    })
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5)])

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(result.appliedConfig.similarityThreshold).toBe(threshold)
    expect(result.matches[0]?.passedThreshold).toBe(threshold < 0.5)
  })

  test("lets a Vietnamese-relevant 0.5 chunk pass the new OpenAI default", async () => {
    mocks.vectorSearch.mockResolvedValue([row("vi", 0.5)])

    const result = await searchKnowledgeChunks({ query: "giá gói Pro" }, config)

    expect(result.matches[0]?.passedThreshold).toBe(true)
  })

  test("applies a valid OpenAI-compatible env threshold", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "text-embedding-3-small",
      provider: "openaiCompatible",
    })
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5), row("b", 0.6)])
    setSimilarityEnv("0.55")

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(result.appliedConfig.similarityThreshold).toBe(0.55)
    expect(
      result.matches.map((match) => [match.id, match.passedThreshold]),
    ).toEqual([
      ["a", false],
      ["b", true],
    ])
  })

  test.each([
    "abc",
    "0",
    "1",
    "1.5",
    "-0.2",
    "",
  ])("falls back to 0.4 for the unusable env value %j", async (value) => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "text-embedding-3-small",
      provider: "openaiCompatible",
    })
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5)])
    setSimilarityEnv(value)

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(result.appliedConfig.similarityThreshold).toBe(0.4)
    expect(result.matches[0]?.passedThreshold).toBe(true)
  })

  test("ignores the OpenAI-compatible env threshold for the openai provider", async () => {
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5)])
    setSimilarityEnv("0.9")

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(result.appliedConfig.similarityThreshold).toBe(0.4)
  })

  test("keeps an explicit threshold above the env override", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "text-embedding-3-small",
      provider: "openaiCompatible",
    })
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5)])
    setSimilarityEnv("0.55")

    const result = await searchKnowledgeChunks(
      { query: "price" },
      { ...config, similarityThreshold: 0.1 },
    )

    expect(result.appliedConfig.similarityThreshold).toBe(0.1)
  })

  test("drops non-numeric file ids before querying", async () => {
    mocks.vectorSearch.mockResolvedValue([])

    const result = await searchKnowledgeChunks(
      { query: "price" },
      { ...config, selectedFileIds: ["abc"] },
    )

    expect(result.matches).toEqual([])
    expect(mocks.vectorSearch).not.toHaveBeenCalled()
  })

  test("returns no matches and warns when rows are malformed", async () => {
    mocks.vectorSearch.mockResolvedValue([row("a", 0.9), row("b", "NaN")])

    const result = await searchKnowledgeChunks({ query: "price" }, config)

    expect(result.matches).toEqual([])
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-1" }),
      "[ai-package] Invalid similarity search results",
    )
  })
})

describe("performFileSearch", () => {
  test("returns only above-threshold chunks in the legacy shape", async () => {
    mocks.vectorSearch.mockResolvedValue([row("a", 0.9), row("b", 0.1)])

    await expect(
      performFileSearch({ query: "price" }, config),
    ).resolves.toEqual([
      {
        id: "a",
        content: "content a",
        aiFileId: "1",
        similarity: 0.9,
        chunkIndex: null,
      },
    ])
  })

  test("uses the configured threshold and limit unchanged", async () => {
    mocks.vectorSearch.mockResolvedValue([row("a", 0.5), row("b", 0.3)])

    const results = await performFileSearch(
      { query: "price" },
      { ...config, maxResults: 3, similarityThreshold: 0.4 },
    )

    expect(results.map((result) => result.id)).toEqual(["a"])
    expect(mocks.vectorSearch).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3 }),
    )
  })
})
