// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import type { CreateWorkspaceMemberAccountRequest } from "../src/features/workspace-members/schema/mutation"

const {
  mockCreateAccountAndAdd,
  mockGetCurrentUserAndTargetWorkspace,
  mockIsCommunity,
} = vi.hoisted(() => ({
  mockCreateAccountAndAdd: vi.fn(),
  mockGetCurrentUserAndTargetWorkspace: vi.fn(),
  mockIsCommunity: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return {
    workspaceActionClient: chain,
    workspaceActionClientAllowExpired: chain,
  }
})

vi.mock("@/env", () => ({ isCommunity: mockIsCommunity }))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mockGetCurrentUserAndTargetWorkspace,
}))

vi.mock("@inboxos.io/business", () => ({
  workspaceMemberService: { createAccountAndAdd: mockCreateAccountAndAdd },
}))

const { createWorkspaceMemberAccountAction } = await import(
  "../src/features/workspace-members/actions/create-workspace-member-account.action"
)
const { getSuperAdminPermissions } = await import(
  "../src/features/workspace-members/helpers"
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

const parsedInput: CreateWorkspaceMemberAccountRequest = {
  email: "new.person@example.com",
  name: "New Person",
  permissions: granularPermissions,
}

function actionCtx(input = parsedInput) {
  return {
    ctx: { user: { id: "user-1" } },
    bindArgsParsedInputs: [WORKSPACE_ID],
    parsedInput: input,
  }
}

function mockCurrentMember(permissions = getSuperAdminPermissions()) {
  mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
    user: { id: "user-1" },
    targetWorkspace: { id: WORKSPACE_ID, ownerId: "owner-1" },
    targetWorkspaceMember: { permissions },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockIsCommunity.mockReturnValue(false)
  mockCreateAccountAndAdd.mockResolvedValue({
    memberId: "member-1",
    userId: "user-new",
    email: "new.person@example.com",
    created: true,
  })
})

describe("createWorkspaceMemberAccountAction", () => {
  test("rejects a non-super-admin before touching the service", async () => {
    mockCurrentMember(granularPermissions)

    await expect(
      (
        createWorkspaceMemberAccountAction as (
          props: unknown,
        ) => Promise<unknown>
      )(actionCtx()),
    ).rejects.toMatchObject({ code: "superAdminRequired", httpStatusCode: 403 })

    expect(mockCreateAccountAndAdd).not.toHaveBeenCalled()
  })

  test("delegates to the shared service with the acting member and edition", async () => {
    mockCurrentMember()

    await expect(
      (
        createWorkspaceMemberAccountAction as (
          props: unknown,
        ) => Promise<unknown>
      )(actionCtx()),
      // `created` stays inside the service: the action must not tell the admin
      // whether the email already had an account.
    ).resolves.toEqual({
      memberId: "member-1",
      userId: "user-new",
      email: "new.person@example.com",
    })

    expect(mockCreateAccountAndAdd).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      actorUserId: "user-1",
      email: "new.person@example.com",
      name: "New Person",
      // The service owns permission resolution (community override included),
      // so the action forwards the submitted set untouched.
      permissions: granularPermissions,
      communityEdition: false,
    })
  })

  test("tells the service when the workspace runs community edition", async () => {
    mockCurrentMember()
    mockIsCommunity.mockReturnValue(true)

    await (
      createWorkspaceMemberAccountAction as (props: unknown) => Promise<unknown>
    )(actionCtx())

    expect(mockCreateAccountAndAdd).toHaveBeenCalledWith(
      expect.objectContaining({ communityEdition: true }),
    )
  })

  test("forwards a missing optional name as undefined", async () => {
    mockCurrentMember()

    await (
      createWorkspaceMemberAccountAction as (props: unknown) => Promise<unknown>
    )(actionCtx({ ...parsedInput, name: undefined }))

    expect(mockCreateAccountAndAdd).toHaveBeenCalledWith(
      expect.objectContaining({ name: undefined }),
    )
  })
})
