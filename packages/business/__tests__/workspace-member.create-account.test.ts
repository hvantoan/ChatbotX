import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  findIdByEmail: vi.fn(),
  findOrProvisionRootUser: vi.fn(),
  hasReachedLimit: vi.fn(),
  insertReturning: vi.fn(),
  insertValues: vi.fn(),
  insert: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  memberRows: [] as unknown[],
  removeMembersForUsers: vi.fn(),
  revokeRealtime: vi.fn().mockResolvedValue(true),
  usageDecrement: vi.fn(),
  usageIncrement: vi.fn(),
  workspaceFindFirst: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => ({
  and: (...args: unknown[]) => ({ and: args }),
  db: {
    insert: mocks.insert,
    query: {
      workspaceModel: { findFirst: mocks.workspaceFindFirst },
    },
    // `isMember` runs `select(...).from(...).where(...).limit(1)`.
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => mocks.memberRows,
        }),
      }),
    }),
  },
  eq: (...args: unknown[]) => ({ eq: args }),
  relationsFilterToSQL: vi.fn(),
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
  dispatchAuditRecord: mocks.audit,
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  tryRevokeWorkspaceMemberRealtimeConnections: mocks.revokeRealtime,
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
  workingHoursService: { removeMembersForUsers: mocks.removeMembersForUsers },
}))

vi.mock("../src/workspace-usage/service", () => ({
  workspaceUsageService: {
    decrement: mocks.usageDecrement,
    increment: mocks.usageIncrement,
  },
}))

const { workspaceMemberService } = await import(
  "../src/workspace-member/service"
)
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

type InsertedMemberValues = {
  workspaceId: string
  userId: string
  role: string
  permissions: Record<string, boolean>
}

function insertedMemberValues(): InsertedMemberValues | undefined {
  return mocks.insertValues.mock.calls[0]?.[0] as
    | InsertedMemberValues
    | undefined
}

beforeEach(() => {
  vi.clearAllMocks()
  mockWorkspace()
  mocks.findIdByEmail.mockResolvedValue(undefined)
  mocks.memberRows = []
  mocks.findOrProvisionRootUser.mockResolvedValue({
    userId: "user-new",
    created: true,
  })
  mocks.hasReachedLimit.mockResolvedValue(false)
  mocks.insert.mockReturnValue({ values: mocks.insertValues })
  mocks.insertValues.mockReturnValue({ returning: mocks.insertReturning })
  mocks.insertReturning.mockResolvedValue([{ id: "member-1" }])
  mocks.usageIncrement.mockResolvedValue(undefined)
  mocks.invalidateCacheByTags.mockResolvedValue(undefined)
})

describe("workspaceMemberService.createAccountAndAdd", () => {
  test("creates the account, mails the password and adds the member", async () => {
    const result = await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.findOrProvisionRootUser).toHaveBeenCalledWith(
      "new.person@example.com",
      { name: "New Person" },
    )
    expect(insertedMemberValues()).toEqual({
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

  test("reuses an existing account without creating or mailing one", async () => {
    mocks.findIdByEmail.mockResolvedValue({ id: "user-existing" })
    mocks.findOrProvisionRootUser.mockResolvedValue({
      userId: "user-existing",
      created: false,
    })

    const result = await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(insertedMemberValues()?.userId).toBe("user-existing")
    expect(result).toMatchObject({
      userId: "user-existing",
      created: false,
    })
  })

  test("audits which branch ran, attributed to the acting user", async () => {
    await workspaceMemberService.createAccountAndAdd(baseInput)
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        detail: "created account + added member new.person@example.com",
        userId: "actor-1",
        workspaceId: WORKSPACE_ID,
      }),
    )

    vi.clearAllMocks()
    mockWorkspace()
    mocks.findIdByEmail.mockResolvedValue({ id: "user-existing" })
    mocks.insert.mockReturnValue({ values: mocks.insertValues })
    mocks.insertValues.mockReturnValue({ returning: mocks.insertReturning })
    mocks.insertReturning.mockResolvedValue([{ id: "member-2" }])
    mocks.usageIncrement.mockResolvedValue(undefined)

    await workspaceMemberService.createAccountAndAdd(baseInput)

    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: "added existing user new.person@example.com",
      }),
    )
  })

  test("rejects a reseller workspace before provisioning or mailing", async () => {
    mockWorkspace("reseller-tenant")

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({
      code: "resellerWorkspaceNotSupported",
      httpStatusCode: 400,
    })

    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("rejects an email that is already a member, changing nothing", async () => {
    mocks.findIdByEmail.mockResolvedValue({ id: "user-existing" })
    mocks.memberRows = [{ userId: "user-existing" }]

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({
      code: "alreadyMember",
      httpStatusCode: 409,
    })

    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("rejects at the team-member limit before provisioning or mailing", async () => {
    mocks.hasReachedLimit.mockResolvedValue(true)

    await expect(
      workspaceMemberService.createAccountAndAdd(baseInput),
    ).rejects.toMatchObject({
      code: "teamMembersLimit",
      httpStatusCode: 400,
    })

    expect(mocks.hasReachedLimit).toHaveBeenCalledWith({
      userId: "owner-1",
      metric: "teamMembers",
    })
    expect(mocks.findOrProvisionRootUser).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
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

    expect(mocks.insert).not.toHaveBeenCalled()
  })

  test("community edition stores the full permission set unnormalized", async () => {
    await workspaceMemberService.createAccountAndAdd({
      ...baseInput,
      communityEdition: true,
    })

    expect(insertedMemberValues()?.permissions).toEqual(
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
