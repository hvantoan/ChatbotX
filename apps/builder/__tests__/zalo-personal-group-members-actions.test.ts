// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findLatestBySource: vi.fn(),
  findByContactWithInboxes: vi.fn(),
  resolveScope: vi.fn(),
  allows: vi.fn(),
  assertCurrentUserCanAccessChatbot: vi.fn(),
  getByInbox: vi.fn(),
  refreshByInbox: vi.fn(),
  listSyncedGroups: vi.fn(),
}))

vi.mock("@inboxos.io/business", () => ({
  contactInboxService: { findLatestBySource: mocks.findLatestBySource },
  conversationService: {
    findByContactWithInboxes: mocks.findByContactWithInboxes,
  },
  conversationMemberScope: {
    resolve: mocks.resolveScope,
    allows: mocks.allows,
  },
}))

vi.mock("@inboxos.io/business/errors", () => ({
  notFoundException: (message: string) =>
    Object.assign(new Error(message), { code: "notFound" }),
}))

vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: mocks.assertCurrentUserCanAccessChatbot,
}))

vi.mock("@/lib/safe-action", () => {
  const buildClient = (kind: "allowExpired" | "mutation") => ({
    bindArgsSchemas: vi.fn(() => ({
      inputSchema: vi.fn(() => ({
        action: vi.fn((handler: unknown) =>
          Object.assign(handler as object, { __client: kind }),
        ),
      })),
      action: vi.fn((handler: unknown) =>
        Object.assign(handler as object, { __client: kind }),
      ),
    })),
  })
  return {
    workspaceActionClient: buildClient("mutation"),
    workspaceActionClientAllowExpired: buildClient("allowExpired"),
  }
})

vi.mock(
  "../src/features/integration-zalo-personal/lib/zalo-personal-group-members",
  () => ({
    getZaloPersonalGroupMembersByInbox: mocks.getByInbox,
    listZaloPersonalSyncedGroups: mocks.listSyncedGroups,
    refreshZaloPersonalGroupMembersByInbox: mocks.refreshByInbox,
  }),
)

const {
  listZaloPersonalGroupMembersAction,
  listZaloPersonalGroupsAction,
  refreshZaloPersonalGroupMembersAction,
} = await import(
  "../src/features/integration-zalo-personal/actions/group-members.action"
)

type ActionHandler = ((props: {
  ctx: {
    user: { id: string }
    workspaceMemberPermissions: Record<string, unknown>
  }
  bindArgsParsedInputs: string[]
  parsedInput?: { inboxId: string; groupId: string }
}) => Promise<unknown>) & { __client?: string }

const ctx = {
  user: { id: "user-1" },
  workspaceMemberPermissions: { onlyAssignedContacts: true },
}

const response = { group: { groupId: "g-1" }, members: [] }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findLatestBySource.mockResolvedValue({
    id: "ci-1",
    contactId: "contact-1",
  })
  mocks.findByContactWithInboxes.mockResolvedValue({
    id: "conv-1",
    assignedUserId: "user-1",
    assignedInboxTeamId: null,
    contactInboxes: [{ id: "ci-1" }],
  })
  mocks.resolveScope.mockResolvedValue({
    chatScope: "assigned",
    teamIds: [],
    userId: "user-1",
  })
  mocks.allows.mockReturnValue(true)
  mocks.assertCurrentUserCanAccessChatbot.mockResolvedValue(undefined)
  mocks.getByInbox.mockResolvedValue(response)
  mocks.refreshByInbox.mockResolvedValue(response)
  mocks.listSyncedGroups.mockResolvedValue([])
})

describe("Zalo Personal group member actions", () => {
  test("stored roster reads use the expired-allowed client and stay DB-only", async () => {
    const action =
      listZaloPersonalGroupMembersAction as unknown as ActionHandler

    await expect(
      action({
        ctx,
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { inboxId: "inbox-1", groupId: "g-1" },
      }),
    ).resolves.toEqual(response)

    expect(action.__client).toBe("allowExpired")
    expect(mocks.getByInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
    })
    expect(mocks.refreshByInbox).not.toHaveBeenCalled()
    expect(mocks.findLatestBySource).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      sourceId: "group:g-1",
    })
  })

  test("refresh uses the mutation-gated client", async () => {
    const action =
      refreshZaloPersonalGroupMembersAction as unknown as ActionHandler

    await expect(
      action({
        ctx,
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { inboxId: "inbox-1", groupId: "g-1" },
      }),
    ).resolves.toEqual(response)

    expect(action.__client).toBe("mutation")
    expect(mocks.refreshByInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      groupId: "g-1",
    })
  })

  test("resolves the member chat scope and allows a conversation inside it", async () => {
    const action =
      listZaloPersonalGroupMembersAction as unknown as ActionHandler

    await action({
      ctx,
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { inboxId: "inbox-1", groupId: "g-1" },
    })

    expect(mocks.resolveScope).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "user-1",
      permissions: ctx.workspaceMemberPermissions,
    })
    expect(mocks.allows).toHaveBeenCalledWith(
      { chatScope: "assigned", teamIds: [], userId: "user-1" },
      expect.objectContaining({ id: "conv-1" }),
    )
  })

  test("restricted members cannot read or refresh rosters outside their chat scope", async () => {
    mocks.allows.mockReturnValue(false)

    for (const action of [
      listZaloPersonalGroupMembersAction,
      refreshZaloPersonalGroupMembersAction,
    ]) {
      await expect(
        (action as unknown as ActionHandler)({
          ctx,
          bindArgsParsedInputs: ["ws-1"],
          parsedInput: { inboxId: "inbox-1", groupId: "g-1" },
        }),
      ).rejects.toMatchObject({ code: "notFound" })
    }

    expect(mocks.getByInbox).not.toHaveBeenCalled()
    expect(mocks.refreshByInbox).not.toHaveBeenCalled()
  })

  test("rejects a cross-workspace or unknown group contact inbox", async () => {
    mocks.findLatestBySource.mockResolvedValue(undefined)
    const action =
      listZaloPersonalGroupMembersAction as unknown as ActionHandler

    await expect(
      action({
        ctx,
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { inboxId: "inbox-1", groupId: "g-other" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })

    expect(mocks.findByContactWithInboxes).not.toHaveBeenCalled()
    expect(mocks.getByInbox).not.toHaveBeenCalled()
  })

  test("rejects when the resolved conversation does not own that contact inbox", async () => {
    mocks.findByContactWithInboxes.mockResolvedValue({
      id: "conv-1",
      assignedUserId: "user-1",
      assignedInboxTeamId: null,
      contactInboxes: [{ id: "ci-other" }],
    })
    const action =
      listZaloPersonalGroupMembersAction as unknown as ActionHandler

    await expect(
      action({
        ctx,
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { inboxId: "inbox-1", groupId: "g-1" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })

    expect(mocks.resolveScope).not.toHaveBeenCalled()
    expect(mocks.getByInbox).not.toHaveBeenCalled()
  })

  test("synced group listing is a DB read allowed after trial expiry", async () => {
    const action = listZaloPersonalGroupsAction as unknown as ActionHandler

    await expect(
      action({
        ctx,
        bindArgsParsedInputs: ["ws-1", "int-1"],
      }),
    ).resolves.toEqual([])

    expect(action.__client).toBe("allowExpired")
    expect(mocks.listSyncedGroups).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationId: "int-1",
    })
  })
})
