// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
  getStoredGroupMembers,
  refreshGroupMembers,
  listSyncedGroups,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  getStoredGroupMembers: vi.fn(),
  refreshGroupMembers: vi.fn(),
  listSyncedGroups: vi.fn(),
}))

vi.mock("@inboxos.io/business", () => ({
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  integrationZaloPersonalService: {
    listByWorkspaceId: vi.fn(),
    findById: vi.fn(),
  },
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
}))

vi.mock(
  "../src/features/integration-zalo-personal/lib/zalo-personal-group-members",
  () => ({
    getZaloPersonalGroupMembers: getStoredGroupMembers,
    refreshZaloPersonalGroupMembers: refreshGroupMembers,
    listZaloPersonalSyncedGroups: listSyncedGroups,
  }),
)

vi.mock(
  "../src/features/integration-zalo-personal/lib/manage-zalo-personal",
  () => ({
    connectZaloPersonalWithCredentials: vi.fn(),
    disconnectZaloPersonalChannel: vi.fn(),
    syncZaloPersonalChannel: vi.fn(),
    updateZaloPersonalChannel: vi.fn(),
  }),
)

vi.mock("../src/features/integration-zalo-personal/lib/gateway", () => ({
  zaloPersonalGateway: {},
}))

const { call } = await import("@orpc/server")
const { zaloPersonalChannelsPublicRouter } = await import(
  "../src/features/integration-zalo-personal/api/public"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (
  permission: "full" | "read_only" = "full",
  scopes: string[] | null = ["channels"],
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const response = {
  group: {
    groupId: "g-1",
    name: "Team",
    avatar: null,
    totalMember: 0,
    returnedCount: 0,
    isTruncated: false,
    creatorId: null,
    adminIds: [],
  },
  members: [],
  syncedAt: null,
  isStale: true,
  membershipStatus: "active" as const,
}

const invoke = (procedure: unknown, input: unknown) =>
  call(procedure as Parameters<typeof call>[0], input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  getStoredGroupMembers.mockResolvedValue(response)
  refreshGroupMembers.mockResolvedValue(response)
})

describe("Zalo Personal group members public API write authorization", () => {
  test("a read_only token can read stored members through GET without mutating", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult("read_only"))

    await expect(
      invoke(zaloPersonalChannelsPublicRouter.listGroupMembers, {
        id: "1",
        groupId: "g-1",
      }),
    ).resolves.toEqual(response)

    expect(getStoredGroupMembers).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "1",
      groupId: "g-1",
    })
    expect(refreshGroupMembers).not.toHaveBeenCalled()
  })

  test("a read_only token is denied the POST refresh route before any roster fetch", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult("read_only"))

    await expect(
      invoke(zaloPersonalChannelsPublicRouter.refreshGroupMembers, {
        id: "1",
        groupId: "g-1",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })

    expect(getStoredGroupMembers).not.toHaveBeenCalled()
    expect(refreshGroupMembers).not.toHaveBeenCalled()
  })

  test("a write token can refresh the snapshot through POST", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult("full"))

    await expect(
      invoke(zaloPersonalChannelsPublicRouter.refreshGroupMembers, {
        id: "1",
        groupId: "g-1",
      }),
    ).resolves.toEqual(response)

    expect(refreshGroupMembers).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "1",
      groupId: "g-1",
    })
    expect(getStoredGroupMembers).not.toHaveBeenCalled()
  })

  test("GET still does not mutate when the stored snapshot is missing", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult("read_only"))
    getStoredGroupMembers.mockResolvedValue(null)

    await expect(
      invoke(zaloPersonalChannelsPublicRouter.listGroupMembers, {
        id: "1",
        groupId: "g-missing",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" })

    expect(refreshGroupMembers).not.toHaveBeenCalled()
  })
})
