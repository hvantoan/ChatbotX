import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The member-admission lock holds one pool connection for its whole
 * transaction (`DATABASE_POOL_MAX=1` is a supported deployment), so every
 * quota read the locked path makes has to run on the caller's client. These
 * tests pin that for the two reads `isTeamMemberLimitReached` performs: the
 * quota row and the live distinct-member count.
 */
const mocks = vi.hoisted(() => {
  const countChain = (rows: unknown[]) => ({
    from: () => ({
      innerJoin: () => ({
        where: async () => rows,
      }),
    }),
  })

  return {
    dbQuotaRow: vi.fn(async () => null as unknown),
    dbSelect: vi.fn(() => countChain([{ count: 0 }])),
    txQuotaRow: vi.fn(async () => null as unknown),
    txSelect: vi.fn(() => countChain([{ count: 0 }])),
    storeGet: vi.fn(async () => null as unknown),
  }
})

vi.mock("@inboxos.io/database/client", () => ({
  and: vi.fn(),
  count: vi.fn(),
  countDistinct: vi.fn(() => ({ count: "distinct" })),
  db: {
    query: {
      userQuotaModel: { findFirst: mocks.dbQuotaRow },
      userModel: { findFirst: vi.fn(async () => ({ tenantId: "1" })) },
    },
    select: mocks.dbSelect,
  },
  eq: vi.fn(() => "eq"),
  inArray: vi.fn(),
  sql: vi.fn(),
}))

vi.mock("@inboxos.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  connectionModel: {},
  contactModel: {},
  userQuotaModel: {},
  workspaceMemberModel: { userId: "workspaceMember.userId" },
  workspaceModel: {
    id: "workspace.id",
    ownerId: "workspace.ownerId",
    tenantId: "workspace.tenantId",
  },
}))

vi.mock("@inboxos.io/redis", () => ({
  distributedStore: {
    delete: vi.fn(async () => undefined),
    get: mocks.storeGet,
    put: vi.fn(async () => undefined),
  },
  cacheConnections: {
    useExisting: vi.fn(async () => ({
      hget: vi.fn(async () => null),
      hincrby: vi.fn(async () => 1),
      hsetnx: vi.fn(async () => 1),
    })),
  },
  invalidateCacheByTags: vi.fn(async () => undefined),
}))

const { userQuotaService } = await import("../src/user-quota/service")

const OWNER = "owner-1"

const txClient = {
  query: { userQuotaModel: { findFirst: mocks.txQuotaRow } },
  select: mocks.txSelect,
}

const activeQuota = { planStatus: "active", teamMembersLimit: 5 }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.NEXT_PUBLIC_EDITION = "community"
  mocks.storeGet.mockResolvedValue(null)
  mocks.dbQuotaRow.mockResolvedValue(activeQuota)
  mocks.txQuotaRow.mockResolvedValue(activeQuota)
  mocks.dbSelect.mockImplementation(() => ({
    from: () => ({
      innerJoin: () => ({ where: async () => [{ count: 4 }] }),
    }),
  }))
  mocks.txSelect.mockImplementation(() => ({
    from: () => ({
      innerJoin: () => ({ where: async () => [{ count: 4 }] }),
    }),
  }))
})

afterAll(() => {
  delete process.env.NEXT_PUBLIC_EDITION
})

describe("userQuotaService.isTeamMemberLimitReached with a caller transaction", () => {
  test("reads the quota row and the live count on the transaction only", async () => {
    const reached = await userQuotaService.isTeamMemberLimitReached(
      { ownerId: OWNER },
      OWNER,
      1,
      txClient as never,
    )

    expect(reached).toBe(false)
    expect(mocks.txQuotaRow).toHaveBeenCalledTimes(1)
    expect(mocks.txSelect).toHaveBeenCalledTimes(1)
    // Nothing may touch the global pool while the admission holds its
    // connection.
    expect(mocks.dbQuotaRow).not.toHaveBeenCalled()
    expect(mocks.dbSelect).not.toHaveBeenCalled()
  })

  test("compares the count read on the transaction against the plan limit", async () => {
    mocks.txSelect.mockImplementation(() => ({
      from: () => ({
        innerJoin: () => ({ where: async () => [{ count: 5 }] }),
      }),
    }))

    await expect(
      userQuotaService.isTeamMemberLimitReached(
        { ownerId: OWNER },
        OWNER,
        1,
        txClient as never,
      ),
    ).resolves.toBe(true)
  })

  test("keeps reading the global pool when no transaction is given", async () => {
    await userQuotaService.isTeamMemberLimitReached({ ownerId: OWNER }, OWNER)

    expect(mocks.dbQuotaRow).toHaveBeenCalledTimes(1)
    expect(mocks.dbSelect).toHaveBeenCalledTimes(1)
    expect(mocks.txQuotaRow).not.toHaveBeenCalled()
    expect(mocks.txSelect).not.toHaveBeenCalled()
  })
})
