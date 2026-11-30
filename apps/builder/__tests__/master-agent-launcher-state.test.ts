// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { getConfigView, normalizeMasterAgentPermissions } = vi.hoisted(() => ({
  getConfigView: vi.fn(),
  normalizeMasterAgentPermissions: (
    permissions: {
      superAdmin?: boolean
      masterAgentUse?: boolean
      masterAgentManage?: boolean
    } | null,
  ) => {
    if (!permissions) {
      return { use: false, manage: false }
    }
    if (permissions.superAdmin) {
      return { use: true, manage: true }
    }
    const manage = permissions.masterAgentManage === true
    return { use: manage || permissions.masterAgentUse === true, manage }
  },
}))

vi.mock("@inboxos.io/business", () => ({
  masterAgentService: { getConfigView },
  normalizeMasterAgentPermissions,
}))

const { resolveMasterAgentLauncherState } = await import(
  "../src/features/master-agent/lib/launcher-state"
)

const configured = {
  configured: true,
  enabled: true,
  autoApproveDiff: false,
  prompt: null,
  llmModels: [],
  classifyModels: [],
  effectiveLlmModels: [{ provider: "openai", model: "gpt-5" }],
  effectiveClassifyModels: [],
}

const unconfigured = {
  ...configured,
  configured: false,
  enabled: false,
  effectiveLlmModels: [],
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolveMasterAgentLauncherState", () => {
  test("a member with use sees the ready launcher", async () => {
    getConfigView.mockResolvedValue(configured)

    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { masterAgentUse: true },
      }),
    ).resolves.toEqual({ visible: true, ready: true, canManage: false })
  })

  test("a member with neither permission sees nothing and triggers no config read", async () => {
    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { contacts: true },
      }),
    ).resolves.toEqual({ visible: false, ready: false, canManage: false })
    expect(getConfigView).not.toHaveBeenCalled()
  })

  test("a manager sees the launcher while it is still unconfigured, in setup mode", async () => {
    getConfigView.mockResolvedValue(unconfigured)

    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { masterAgentManage: true },
      }),
    ).resolves.toEqual({ visible: true, ready: false, canManage: true })
  })

  test("a use-only member does not see an unconfigured agent", async () => {
    getConfigView.mockResolvedValue(unconfigured)

    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { masterAgentUse: true },
      }),
    ).resolves.toEqual({ visible: false, ready: false, canManage: false })
  })

  test("an enabled agent with no resolvable model counts as unconfigured", async () => {
    getConfigView.mockResolvedValue({ ...configured, effectiveLlmModels: [] })

    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { masterAgentUse: true },
      }),
    ).resolves.toEqual({ visible: false, ready: false, canManage: false })
  })

  test("superAdmin holds both levels", async () => {
    getConfigView.mockResolvedValue(configured)

    await expect(
      resolveMasterAgentLauncherState({
        workspaceId: "ws-1",
        permissions: { superAdmin: true },
      }),
    ).resolves.toEqual({ visible: true, ready: true, canManage: true })
  })
})
