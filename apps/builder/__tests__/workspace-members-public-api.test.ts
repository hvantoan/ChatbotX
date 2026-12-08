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

const { createAccountAndAdd, isCommunity } = vi.hoisted(() => ({
  createAccountAndAdd: vi.fn(),
  isCommunity: vi.fn(() => false),
}))

vi.mock("@/env", () => ({ isCommunity }))

vi.mock("@inboxos.io/business", () => ({
  workspaceMemberService: {
    createAccountAndAdd,
    findByIdWithUser: vi.fn(),
    listPaginated: vi.fn(),
  },
  // `packages/auth` resolves trusted origins through this service when the
  // auth context initializes. Without it the mock throws from `trustedOrigins`
  // inside better-auth, where the rejection is unhandled.
  customDomainService: { listActiveDomains: vi.fn(async () => []) },
}))

await import("@/features/workspace-members/api/public")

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

const createAccount = findProcedure("POST", "/v1/members")

// Read before `beforeEach` clears the mock: scopes are taken at import time.
const scopesAtImport = workspaceTokenAuthAPIForScope.mock.calls.map(
  ([scope]) => scope,
)

const contextFor = (permissions?: Record<string, boolean>) => ({
  workspace: { id: "ws-1" },
  ...(permissions
    ? {
        member: { userId: "member-user-1", permissions },
        user: { id: "user-1" },
      }
    : {}),
})

const input = {
  email: "New.Person@Example.com",
  name: "New Person",
  permissions: {
    superAdmin: false,
    analytics: true,
    flows: false,
    contacts: true,
    onlyAssignedContacts: true,
    emailAndPhone: false,
    broadcast: false,
    ecommerce: false,
    masterAgentUse: false,
    masterAgentManage: false,
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  isCommunity.mockReturnValue(false)
  createAccountAndAdd.mockResolvedValue({
    memberId: "member-1",
    userId: "user-new",
    email: "new.person@example.com",
    created: true,
  })
})

describe("workspaceMembers.createAccount", () => {
  test("sits on the settings scope, not the roster's inbox scope", () => {
    expect(scopesAtImport).toEqual(["inbox", "settings"])
  })

  test("a workspace-token caller needs no member identity", async () => {
    const result = await createAccount.handler?.({
      context: contextFor(),
      input,
    })

    // The service reports whether an account was provisioned, but the public
    // response must not: that would disclose account existence per email.
    expect(result).toEqual({
      memberId: "member-1",
      userId: "user-new",
      email: "new.person@example.com",
    })
    expect(result).not.toHaveProperty("created")

    expect(createAccountAndAdd).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      actorUserId: undefined,
      // Normalizing (trim + lowercase) is the service's job, so the raw input
      // is what crosses the boundary.
      email: "New.Person@Example.com",
      name: "New Person",
      permissions: input.permissions,
      communityEdition: false,
    })
  })

  test("a member principal below super admin is refused before any write", async () => {
    await expect(
      createAccount.handler?.({
        context: contextFor({ superAdmin: false, contacts: true }),
        input,
      }),
    ).rejects.toMatchObject({
      code: "superAdminRequired",
      httpStatusCode: 403,
    })

    expect(createAccountAndAdd).not.toHaveBeenCalled()
  })

  test("a super-admin member passes their own id as the audit actor", async () => {
    await createAccount.handler?.({
      context: contextFor({ superAdmin: true }),
      input,
    })

    expect(createAccountAndAdd).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user-1" }),
    )
  })

  test("community edition is forwarded to the service", async () => {
    isCommunity.mockReturnValue(true)

    await createAccount.handler?.({ context: contextFor(), input })

    expect(createAccountAndAdd).toHaveBeenCalledWith(
      expect.objectContaining({ communityEdition: true }),
    )
  })
})
