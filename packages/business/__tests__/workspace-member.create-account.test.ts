import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * `createAccountAndAdd` runs admission inside one transaction that takes a
 * per-owner advisory lock, so these mocks model a real (single) transaction
 * client: `execute` is the lock, `select`/`insert` are the re-checks and the
 * membership write. `order` records the sequence so the tests can prove the
 * lock comes first and the write last.
 */
const mocks = vi.hoisted(() => {
  const order: string[] = []
  const state = {
    atLimit: false,
    existingUser: undefined as { id: string } | undefined,
    insertedValues: undefined as
      | {
          workspaceId: string
          userId: string
          role: string
          permissions: Record<string, boolean>
        }
      | undefined,
    lockStatement: undefined as unknown,
    memberRows: [] as unknown[],
  }

  const execute = vi.fn((statement: unknown) => {
    state.lockStatement = statement
    order.push("lock")
  })

  const select = () => ({
    from: () => ({
      where: () => ({ limit: async () => state.memberRows }),
    }),
  })

  const insertValues = vi.fn((values: never) => {
    state.insertedValues = values
    order.push("insert")
    return { returning: vi.fn(async () => [{ id: "member-1" }]) }
  })

  const client = {
    execute,
    insert: vi.fn(() => ({ values: insertValues })),
    select,
  }

  const transaction = vi.fn(
    async (fn: (tx: typeof client) => Promise<unknown>) => {
      order.push("begin")
      try {
        const result = await fn(client)
        order.push("commit")
        return result
      } catch (error) {
        order.push("rollback")
        throw error
      }
    },
  )

  return {
    client,
    findIdByEmail: vi.fn(() => {
      order.push("user-lookup")
      return state.existingUser
    }),
    findOrProvisionRootUser: vi.fn(),
    hasReachedLimit: vi.fn(() => {
      order.push("quota")
      return state.atLimit
    }),
    insertValues,
    invalidateCacheByTags: vi.fn(async () => undefined),
    order,
    state,
    sqlTag: vi.fn((...args: unknown[]) => ({ sql: args })),
    transaction,
    workspaceFindFirst: vi.fn(),
  }
})

vi.mock("@inboxos.io/database/client", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  db: {
    ...mocks.client,
    query: {
      workspaceModel: { findFirst: mocks.workspaceFindFirst },
    },
    transaction: mocks.transaction,
  },
  eq: (...args: unknown[]) => ({ eq: args }),
  relationsFilterToSQL: vi.fn(),
  sql: mocks.sqlTag,
}))

vi.mock("@inboxos.io/database/partials", () => ({
  ROOT_TENANT_ID: "root-tenant",
  workspaceMemberRoles: { enum: { owner: "owner", agent: "agent" } },
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  userRepository: { findIdByEmail: mocks.findIdByEmail },
  workspaceMemberRepository: { listPermissionsByUserIds: vi.fn() },
}))

vi.mock("@inboxos.io/database/schema", () => ({
  workspaceMemberModel: {
    id: "workspaceMember.id",
    workspaceId: "workspaceMember.workspaceId",
    userId: "workspaceMember.userId",
  },
}))

vi.mock("@inboxos.io/database/utils", () => ({
  getPaginationWithDefaults: vi.fn(() => ({ limit: 10, offset: 0 })),
  likeContains: (value: string) => `%${value}%`,
}))

vi.mock("@inboxos.io/redis", () => ({
  withCache: vi.fn(),
  invalidateCacheByTags: mocks.invalidateCacheByTags,
}))

vi.mock("@inboxos.io/utils/placeholder-email", () => ({
  isPlaceholderEmail: (email: string) =>
    email.endsWith("@facebook.placeholder.invalid"),
}))

vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(),
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  tryRevokeWorkspaceMemberRealtimeConnections: vi.fn().mockResolvedValue(true),
}))

vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: { hasReachedLimit: mocks.hasReachedLimit },
}))

vi.mock("../src/user/provision-root-user", () => ({
  findOrProvisionRootUser: mocks.findOrProvisionRootUser,
}))

vi.mock("../src/working-hours/cache-tag", () => ({
  workingHoursCacheTag: (workspaceId: string) =>
    `workspaces:${workspaceId}:hours`,
}))

vi.mock("../src/working-hours/service", () => ({
  workingHoursService: { removeMembersForUsers: vi.fn() },
}))

vi.mock("../src/workspace-usage/service", () => ({
  workspaceUsageService: {
    decrement: vi.fn(),
    increment: vi.fn(() => {
      mocks.order.push("usage")
    }),
  },
}))

const { workspaceMemberService } = await import(
  "../src/workspace-member/service"
)
const { dispatchAuditRecord } = await import("../src/audit/dispatcher")
const { FULL_WORKSPACE_MEMBER_PERMISSIONS } = await import(
  "../src/workspace-member/permissions"
)

const WORKSPACE_ID = "ws-1"

const granularPermissions = {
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
}

/** The same shape the invite dialog submits; the service normalizes it. */
const normalizedGranularPermissions = {
  ...granularPermissions,
  onlyAssignedContacts: false,
}

const baseInput = {
  workspaceId: WORKSPACE_ID,
  actorUserId: "actor-1",
  email: "New.Person@Example.com ",
  name: "New Person",
  permissions: granularPermissions,
  communityEdition: false,
}

function mockWorkspace(tenantId = "root-tenant") {
  mocks.workspaceFindFirst.mockResolvedValue({
    id: WORKSPACE_ID,
    ownerId: "owner-1",
    tenantId,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.order.length = 0
  mocks.state.atLimit = false
  mocks.state.existingUser = undefined
  mocks.state.insertedValues = undefined
  mocks.state.lockStatement = undefined
  mocks.state.memberRows = []
  mockWorkspace()
  mocks.findOrProvisionRootUser.mockResolvedValue({
    userId: "user-new",
    created: true,
  })
  mocks.invalidateCacheByTags.mockResolvedValue(undefined)
})

describe("workspaceMemberService.createAccountAndAdd", () => {
  test("creates the account, mails the password and adds the member", async () => {
    const result = await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.findOrProvisionRootUser).toHaveBeenCalledWith(
      "new.person@example.com",
      { name: "New Person" },
      mocks.client,
    )
    expect(mocks.state.insertedValues).toEqual({
      workspaceId: WORKSPACE_ID,
      userId: "user-new",
      role: "agent",
      permissions: normalizedGranularPermissions,
    })
    expect(result).toEqual({
      memberId: "member-1",
      userId: "user-new",
      email: "new.person@example.com",
      created: true,
    })
  })

  test("serializes admission: the owner lock runs before the re-checks and the write, inside one transaction", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.order).toEqual([
      "begin",
      "lock",
      "user-lookup",
      "quota",
      "insert",
      "usage",
      "commit",
    ])

    const [strings, lockKey] = mocks.sqlTag.mock.calls[0] as [string[], string]
    expect(strings.join("")).toContain(
      "select pg_advisory_xact_lock(hashtextextended(",
    )
    expect(lockKey).toBe("team-members:owner-1")
  })

  test("re-checks membership under the lock, so a second admission sees the first one's committed row", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)

    // What the second, serialized request sees: the user now exists and the
    // membership row it wrote is already committed.
    mocks.state.existingUser = { id: "user-new" }
    mocks.state.memberRows = [{ userId: "user-new" }]
    mocks.order.length = 0

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({ code: "alreadyMember", httpStatusCode: 409 })

    expect(mocks.order).toEqual(["begin", "lock", "user-lookup", "rollback"])
    expect(mocks.findOrProvisionRootUser).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dispatchAuditRecord)).toHaveBeenCalledTimes(1)
  })

  test("runs the quota read on the admission transaction, never the global pool", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)

    // A second connection for the count while the admission holds the first is
    // exactly the stall the review found (DATABASE_POOL_MAX=1).
    expect(mocks.hasReachedLimit).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "teamMembers",
      tx: mocks.client,
    })
  })

  test("re-checks the quota under the lock, after the lock is held", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)
    mocks.state.atLimit = true
    mocks.order.length = 0

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({ code: "teamMembersLimit", httpStatusCode: 400 })

    // The lock is the first thing inside the transaction, so the quota read is
    // serialized against every other admission for this owner.
    expect(mocks.order).toEqual([
      "begin",
      "lock",
      "user-lookup",
      "quota",
      "rollback",
    ])
    expect(mocks.insertValues).toHaveBeenCalledTimes(1)
  })

  test("reuses an existing account without creating or mailing one", async () => {
    mocks.state.existingUser = { id: "user-existing" }
    mocks.findOrProvisionRootUser.mockResolvedValue({
      userId: "user-existing",
      created: false,
    })

    const result = await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.state.insertedValues?.userId).toBe("user-existing")
    expect(result).toMatchObject({ userId: "user-existing", created: false })
  })

  test("audits which branch ran, attributed to the acting user", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)
    expect(vi.mocked(dispatchAuditRecord)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        detail: "created account + added member new.person@example.com",
        userId: "actor-1",
        workspaceId: WORKSPACE_ID,
      }),
    )

    mocks.state.existingUser = { id: "user-existing" }
    mocks.findOrProvisionRootUser.mockClear()
    mocks.order.length = 0

    await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(vi.mocked(dispatchAuditRecord)).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detail: "added existing user new.person@example.com",
      }),
    )
  })

  test("rejects a reseller workspace before opening the transaction", async () => {
    mockWorkspace("reseller-tenant")

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({
      code: "resellerWorkspaceNotSupported",
      httpStatusCode: 400,
    })

    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.insertValues).not.toHaveBeenCalled()
  })

  test("rejects at the team-member limit before provisioning or mailing", async () => {
    mocks.state.atLimit = true

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({
      code: "teamMembersLimit",
      httpStatusCode: 400,
    })

    expect(mocks.hasReachedLimit).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "teamMembers",
      tx: mocks.client,
    })
    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.insertValues).not.toHaveBeenCalled()
  })

  test("a failed credentials mail propagates and inserts no member", async () => {
    mocks.findOrProvisionRootUser.mockRejectedValue(
      Object.assign(new Error("smtp down"), {
        code: "credentialsEmailFailed",
        httpStatusCode: 502,
      }),
    )

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({ code: "credentialsEmailFailed" })

    // The mail runs inside the transaction, so the whole admission rolls back:
    // no user row (provisioning) and no membership.
    expect(mocks.insertValues).not.toHaveBeenCalled()
    expect(mocks.invalidateCacheByTags).not.toHaveBeenCalled()
  })

  test("community edition stores the full permission set unnormalized", async () => {
    await workspaceMemberService.createAccountAndAdd({
      ...baseInput,
      communityEdition: true,
    })

    expect(mocks.state.insertedValues?.permissions).toEqual(
      FULL_WORKSPACE_MEMBER_PERMISSIONS,
    )
  })

  test("rejects a placeholder email", async () => {
    await expect(
      workspaceMemberService.createAccountAndAdd({
        ...baseInput,
        email: "fb-1@facebook.placeholder.invalid",
      }),
    ).rejects.toMatchObject({ code: "invalidEmail", httpStatusCode: 400 })
  })

  test("rejects an unknown workspace", async () => {
    mocks.workspaceFindFirst.mockResolvedValue(undefined)

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
