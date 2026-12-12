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

const { aiDefaultsService, aiProviderHealthService, listModels } = vi.hoisted(
  () => ({
    aiDefaultsService: { get: vi.fn(), update: vi.fn() },
    aiProviderHealthService: { getOverview: vi.fn(), testConnection: vi.fn() },
    listModels: vi.fn(),
  }),
)

vi.mock("@inboxos.io/business", () => ({
  aiDefaultsService,
  aiProviderHealthService,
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
  customDomainService: { listActiveDomains: vi.fn(async () => []) },
  hasWorkspacePermission: (
    permissions: Record<string, boolean | undefined>,
    key: string,
  ) => permissions.superAdmin === true || permissions[key] === true,
}))

vi.mock("@inboxos.io/business/ai-model-catalog", () => ({
  AiModelCatalogError: class extends Error {},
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

const getHealth = findProcedure("GET", "/v1/ai-providers/health")
const testConnection = findProcedure("POST", "/v1/ai-providers/test-connection")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("health", () => {
  test("a member with masterAgentManage reads the overview", async () => {
    const overview = {
      providers: [
        { provider: "openai", state: "invalidKey", usable: false },
        { provider: "gemini", state: "healthy", usable: true },
      ],
      usableCount: 1,
      warning: true,
    }
    aiProviderHealthService.getOverview.mockResolvedValueOnce(overview)

    const result = await getHealth.handler?.({
      context: contextFor({ masterAgentManage: true }),
    })

    expect(aiProviderHealthService.getOverview).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
    expect(result).toBe(overview)
  })

  test("a member without manage is refused before any read", async () => {
    await expect(
      getHealth.handler?.({
        context: contextFor({ contacts: true, masterAgentUse: true }),
      }),
    ).rejects.toMatchObject({
      code: "masterAgentForbidden",
      httpStatusCode: 403,
    })
    expect(aiProviderHealthService.getOverview).not.toHaveBeenCalled()
  })

  test("a workspace-token caller needs no member permission", async () => {
    aiProviderHealthService.getOverview.mockResolvedValueOnce({
      providers: [],
      usableCount: 0,
      warning: false,
    })

    await getHealth.handler?.({ context: contextFor() })

    expect(aiProviderHealthService.getOverview).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
  })
})

describe("testConnection", () => {
  test("a built-in provider reaches the service", async () => {
    aiProviderHealthService.testConnection.mockResolvedValueOnce({
      status: "ok",
      provider: "openai",
    })

    const result = await testConnection.handler?.({
      context: contextFor({ masterAgentManage: true }),
      input: { provider: "openai" },
    })

    expect(aiProviderHealthService.testConnection).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
      integrationId: undefined,
    })
    expect(result).toMatchObject({ status: "ok" })
  })

  test("an OpenAI-compatible selector maps to its integration id", async () => {
    aiProviderHealthService.testConnection.mockResolvedValueOnce({
      status: "ok",
      provider: "openaiCompatible",
      integrationId: "int-1",
    })

    await testConnection.handler?.({
      context: contextFor({ masterAgentManage: true }),
      input: { integrationId: "int-1" },
    })

    expect(aiProviderHealthService.testConnection).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: undefined,
      integrationId: "int-1",
    })
  })

  test("both selectors at once is a validation error", async () => {
    await expect(
      testConnection.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: { provider: "openai", integrationId: "int-1" },
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(aiProviderHealthService.testConnection).not.toHaveBeenCalled()
  })

  test("neither selector is a validation error", async () => {
    await expect(
      testConnection.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: {},
      }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(aiProviderHealthService.testConnection).not.toHaveBeenCalled()
  })

  test("a failed probe is data, not an HTTP error", async () => {
    aiProviderHealthService.testConnection.mockResolvedValueOnce({
      status: "invalidKey",
      provider: "openai",
    })

    await expect(
      testConnection.handler?.({
        context: contextFor({ masterAgentManage: true }),
        input: { provider: "openai" },
      }),
    ).resolves.toMatchObject({ status: "invalidKey" })
  })

  test("a member without manage cannot probe a connection", async () => {
    await expect(
      testConnection.handler?.({
        context: contextFor({ contacts: true }),
        input: { provider: "openai" },
      }),
    ).rejects.toMatchObject({ code: "masterAgentForbidden" })
    expect(aiProviderHealthService.testConnection).not.toHaveBeenCalled()
  })
})
