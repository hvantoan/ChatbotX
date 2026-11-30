import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findDefaults: vi.fn(),
  findIntegrations: vi.fn(),
  insertValues: [] as Record<string, unknown>[],
  onConflict: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => ({
  db: {
    query: {
      workspaceAiDefaultsModel: { findFirst: mocks.findDefaults },
      integrationModel: { findMany: mocks.findIntegrations },
    },
    insert: () => ({
      values: (value: Record<string, unknown>) => {
        mocks.insertValues.push(value)
        return { onConflictDoUpdate: mocks.onConflict }
      },
    }),
  },
}))

vi.mock("@inboxos.io/database/schema", () => ({
  workspaceAiDefaultsModel: {
    id: "WorkspaceAiDefaults.id",
    workspaceId: "WorkspaceAiDefaults.workspaceId",
    classifyModels: "WorkspaceAiDefaults.classifyModels",
    llmModels: "WorkspaceAiDefaults.llmModels",
  },
  integrationModel: {
    workspaceId: "Integration.workspaceId",
    integrationType: "Integration.integrationType",
  },
}))

const { AiDefaultsService } = await import("../service")

const openai = (model: string) => ({ provider: "openai" as const, model })

describe("AiDefaultsService", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.insertValues.length = 0
    mocks.findIntegrations.mockResolvedValue([{ integrationType: "openai" }])
  })

  test("a workspace with no row reports empty defaults", async () => {
    mocks.findDefaults.mockResolvedValue(undefined)

    await expect(new AiDefaultsService().get("ws-1")).resolves.toEqual({
      classifyModels: [],
      llmModels: [],
    })
  })

  test("update writes the whole row on the workspace conflict key", async () => {
    mocks.findDefaults.mockResolvedValue(undefined)

    await new AiDefaultsService().update({
      workspaceId: "ws-1",
      classifyModels: [openai("gpt-5-mini")],
      llmModels: [openai("gpt-5")],
    })

    expect(mocks.insertValues.at(-1)).toMatchObject({
      workspaceId: "ws-1",
      classifyModels: [openai("gpt-5-mini")],
      llmModels: [openai("gpt-5")],
    })
    expect(mocks.onConflict).toHaveBeenCalledWith({
      target: "WorkspaceAiDefaults.workspaceId",
      set: expect.objectContaining({
        llmModels: [openai("gpt-5")],
      }),
    })
  })

  test("a default naming an unconnected provider is rejected", async () => {
    mocks.findDefaults.mockResolvedValue(undefined)
    mocks.findIntegrations.mockResolvedValue([])

    await expect(
      new AiDefaultsService().update({
        workspaceId: "ws-1",
        llmModels: [openai("gpt-5")],
      }),
    ).rejects.toThrow("not connected")
    expect(mocks.insertValues).toHaveLength(0)
  })

  test("an OpenAI-compatible entry is accepted when that integration is connected", async () => {
    mocks.findDefaults.mockResolvedValue(undefined)
    mocks.findIntegrations.mockResolvedValue([
      { integrationType: "openaiCompatible" },
    ])

    await expect(
      new AiDefaultsService().update({
        workspaceId: "ws-1",
        llmModels: [
          { kind: "openaiCompatible", integrationId: "int-1", model: "llama" },
        ],
      }),
    ).resolves.toMatchObject({
      llmModels: [
        { kind: "openaiCompatible", integrationId: "int-1", model: "llama" },
      ],
    })
  })

  test("resolveModels applies override, then workspace default, then fallback", async () => {
    mocks.findDefaults.mockResolvedValue({
      classifyModels: [openai("workspace-classify")],
      llmModels: [openai("workspace-llm")],
    })
    const service = new AiDefaultsService()

    await expect(
      service.resolveModels({
        workspaceId: "ws-1",
        kind: "classify",
        override: [openai("own-classify")],
        fallback: [openai("agent")],
      }),
    ).resolves.toEqual([openai("own-classify")])

    await expect(
      service.resolveModels({ workspaceId: "ws-1", kind: "classify" }),
    ).resolves.toEqual([openai("workspace-classify")])

    mocks.findDefaults.mockResolvedValue(undefined)
    await expect(
      service.resolveModels({
        workspaceId: "ws-1",
        kind: "classify",
        fallback: [openai("agent")],
      }),
    ).resolves.toEqual([openai("agent")])
  })
})
