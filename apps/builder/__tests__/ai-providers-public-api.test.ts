// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
}

type ProcedureHandler = (args: unknown) => Promise<unknown>

type CapturedProcedure = { route: RouteConfig; handler?: ProcedureHandler }

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)
    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: ProcedureHandler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn((_scope: string) => ({
      route: vi.fn((config: RouteConfig) => makeProcedure(config)),
    })),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const { aiDefaultsService, listModels, normalizeMasterAgentPermissions } =
  vi.hoisted(() => ({
    aiDefaultsService: { get: vi.fn(), update: vi.fn() },
    listModels: vi.fn(),
    normalizeMasterAgentPermissions: (permissions: {
      superAdmin?: boolean
      masterAgentUse?: boolean
      masterAgentManage?: boolean
    }) => {
      if (permissions.superAdmin) {
        return { use: true, manage: true }
      }
      const manage = permissions.masterAgentManage === true
      return { use: manage || permissions.masterAgentUse === true, manage }
    },
  }))

vi.mock("@inboxos.io/business", () => ({
  aiDefaultsService,
  normalizeMasterAgentPermissions,
  // `packages/auth` resolves trusted origins through this service when the
  // auth context initializes. Without it the mock throws from `trustedOrigins`
  // inside better-auth, where the rejection is unhandled — all tests pass but
  // the CI run still fails.
  customDomainService: { listActiveDomains: vi.fn(async () => []) },
  hasWorkspacePermission: (
    permissions: Record<string, boolean | undefined>,
    key: string,
  ) => permissions.superAdmin === true || permissions[key] === true,
}))

class MockCatalogError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

vi.mock("@inboxos.io/business/ai-model-catalog", () => ({
  AiModelCatalogError: MockCatalogError,
  aiModelCatalogService: { listModels },
}))

await import("@/features/ai-providers/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (candidate) =>
      candidate.route.method === method && candidate.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const contextFor = (permissions?: Record<string, boolean>) => ({
  workspace: { id: "ws-1" },
  ...(permissions ? { member: { permissions } } : {}),
})

// Read before `beforeEach` clears the mock: the scope is taken at import time.
const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

const getDefaults = findProcedure("GET", "/v1/ai-providers/defaults")
const updateDefaults = findProcedure("PATCH", "/v1/ai-providers/defaults")
const listProviderModels = findProcedure("GET", "/v1/ai-providers/models")

beforeEach(() => {
  vi.clearAllMocks()
})

test("the router sits on the automation scope", () => {
  expect(scopeArgAtImport).toBe("automation")
})

describe("defaults", () => {
  test("a member with masterAgentManage reads the defaults", async () => {
    aiDefaultsService.get.mockResolvedValueOnce({
      classifyModels: [],
      llmModels: [{ provider: "openai", model: "gpt-5" }],
    })

    await getDefaults.handler?.({
      context: contextFor({ masterAgentManage: true }),
    })

    expect(aiDefaultsService.get).toHaveBeenCalledWith("ws-1")
  })

  test("a member without manage is refused before any read", async () => {
    await expect(
      getDefaults.handler?.({
        context: contextFor({ contacts: true, masterAgentUse: true }),
      }),
    ).rejects.toMatchObject({
      code: "masterAgentForbidden",
      httpStatusCode: 403,
    })
    expect(aiDefaultsService.get).not.toHaveBeenCalled()
  })

  test("a workspace-token caller needs no member permission", async () => {
    aiDefaultsService.get.mockResolvedValueOnce({
      classifyModels: [],
      llmModels: [],
    })

    await getDefaults.handler?.({ context: contextFor() })

    expect(aiDefaultsService.get).toHaveBeenCalledWith("ws-1")
  })

  test("update passes both lists to the service", async () => {
    aiDefaultsService.update.mockResolvedValueOnce({
      classifyModels: [{ provider: "openai", model: "gpt-5-mini" }],
      llmModels: [{ provider: "openai", model: "gpt-5" }],
    })

    await updateDefaults.handler?.({
      context: contextFor({ masterAgentManage: true }),
      input: {
        classifyModels: [{ provider: "openai", model: "gpt-5-mini" }],
        llmModels: [{ provider: "openai", model: "gpt-5" }],
      },
    })

    expect(aiDefaultsService.update).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      classifyModels: [{ provider: "openai", model: "gpt-5-mini" }],
      llmModels: [{ provider: "openai", model: "gpt-5" }],
    })
  })

  test("the flows permission keeps its existing power over AI defaults", async () => {
    aiDefaultsService.update.mockResolvedValueOnce({
      classifyModels: [],
      llmModels: [],
    })

    await updateDefaults.handler?.({
      context: contextFor({ flows: true }),
      input: { llmModels: [] },
    })

    expect(aiDefaultsService.update).toHaveBeenCalled()
  })
})

describe("listModels", () => {
  test("a provider selector reaches the catalog service", async () => {
    listModels.mockResolvedValueOnce({
      models: [{ id: "gpt-5" }],
      manualAllowed: true,
    })

    const result = await listProviderModels.handler?.({
      context: contextFor({ masterAgentManage: true }),
      input: { provider: "openai" },
    })

    expect(listModels).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(result).toMatchObject({ models: [{ id: "gpt-5" }] })
  })

  test("an OpenAI-compatible selector maps to its integration id", async () => {
    listModels.mockResolvedValueOnce({ models: [], manualAllowed: true })

    await listProviderModels.handler?.({
      context: contextFor({ masterAgentManage: true }),
      input: { integrationId: "int-1" },
    })

    expect(listModels).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      openaiCompatibleIntegrationId: "int-1",
    })
  })

  test("both selectors at once is a validation error", async () => {
    await expect(
      listProviderModels.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: { provider: "openai", integrationId: "int-1" },
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(listModels).not.toHaveBeenCalled()
  })

  test("a blocked base URL surfaces the ssrfBlocked code, never an upstream body", async () => {
    listModels.mockRejectedValueOnce(
      new MockCatalogError("ssrfBlocked", "That endpoint is not allowed."),
    )

    await expect(
      listProviderModels.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: { integrationId: "int-1" },
      }),
    ).rejects.toMatchObject({ code: "ssrfBlocked", httpStatusCode: 400 })
  })

  test("an unreachable provider maps to 502", async () => {
    listModels.mockRejectedValueOnce(
      new MockCatalogError("unreachable", "The provider could not be reached."),
    )

    await expect(
      listProviderModels.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: { provider: "openai" },
      }),
    ).rejects.toMatchObject({ code: "unreachable", httpStatusCode: 502 })
  })
})
