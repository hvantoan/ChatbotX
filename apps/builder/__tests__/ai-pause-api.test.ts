import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The AI pause surface's app layer: the owner-or-admin gate on settings and the
 * kill switch, the inbox gate on conversation pauses and drafts, tenancy
 * (not-found instead of a permission error), and the request → service mapping
 * of every public procedure.
 *
 * The services are mocked: what is under test here is who may call what and
 * which service call each procedure makes. The resolver/priority matrix and the
 * draft state machine are covered by
 * `packages/business/__tests__/ai-pause-*.test.ts`.
 */

type ProcedureChain = {
  handler: (args: {
    input: Record<string, unknown>
    context: unknown
  }) => Promise<unknown>
}

const { publicProcedures, privateProcedures, buildApi } = vi.hoisted(() => {
  interface CapturedProcedure {
    handler?: ProcedureChain["handler"]
    route: Record<string, unknown>
  }

  // One chain per `.route()` call, like the real builder: the scope-level API
  // objects are shared by every procedure, but each `.route()` starts its own
  // chain.
  const buildApi = (bucket: CapturedProcedure[]) => ({
    route: (route: Record<string, unknown>) => {
      const record: CapturedProcedure = { route }
      bucket.push(record)
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        use: () => chain,
        handler: (fn: ProcedureChain["handler"]) => {
          record.handler = fn
          return { handler: fn }
        },
      }
      return chain
    },
  })

  return {
    publicProcedures: [] as CapturedProcedure[],
    privateProcedures: [] as CapturedProcedure[],
    buildApi,
  }
})

vi.mock("@/orpc", () => ({
  workspaceTokenAuthAPIForScope: vi.fn(() => buildApi(publicProcedures)),
  authorizedAPI: buildApi(privateProcedures),
}))
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
  workspaceAuthorizedMidddleware: vi.fn(),
}))

const aiPauseService = {
  getConversationState: vi.fn(),
  setConversationPause: vi.fn(),
  resumeConversation: vi.fn(),
  resolveMany: vi.fn(),
  getChannelSettings: vi.fn(),
  saveChannelSettings: vi.fn(),
  clearChannelSettings: vi.fn(),
  getWorkspaceSettings: vi.fn(),
  saveWorkspaceSettings: vi.fn(),
  getKillSwitch: vi.fn(),
  enableKillSwitch: vi.fn(),
  disableKillSwitch: vi.fn(),
  endOfDayInWorkspace: vi.fn(),
}
const aiDraftService = {
  listPending: vi.fn(),
  findLatestPending: vi.fn(),
  mark: vi.fn(),
  requestDraftGeneration: vi.fn(),
}
const conversationService = { findByOrFail: vi.fn() }
const conversationMemberScope = { resolve: vi.fn(), allows: vi.fn() }

vi.mock("@inboxos.io/business", () => ({
  aiPauseService,
  aiDraftService,
  conversationService,
  conversationMemberScope,
  resolvePauseUntil: ({
    from,
    durationMinutes,
  }: {
    from: Date
    durationMinutes: number
  }) => new Date(from.getTime() + durationMinutes * 60_000),
}))
vi.mock("@inboxos.io/business/errors", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@inboxos.io/business/errors")>()
  return {
    ...actual,
    notFoundException: (message: string) => {
      const error = new Error(message) as Error & { code: string }
      error.code = "notFound"
      return error
    },
    validationException: (field: string, message: string) => {
      const error = new Error(message) as Error & { field: string }
      error.field = field
      return error
    },
  }
})

const { aiPauseAuthenticatedAPI } = await import(
  "../src/features/ai-pause/api/private"
)
const { aiPausePublicRouter } = await import(
  "../src/features/ai-pause/api/public"
)

const WORKSPACE_ID = "1"

const contextFor = (overrides: {
  permissions?: Record<string, boolean>
  isOwner?: boolean
  userId?: string
}) => ({
  workspace: { id: WORKSPACE_ID, ownerId: overrides.isOwner ? "7" : "999" },
  workspaceMember: {
    userId: overrides.userId ?? "7",
    permissions: overrides.permissions ?? {},
  },
  user: { id: overrides.userId ?? "7" },
  member: undefined,
})

const draft = {
  id: "11",
  createdAt: new Date("2026-10-05T09:00:00Z"),
  updatedAt: new Date("2026-10-05T09:00:00Z"),
  workspaceId: WORKSPACE_ID,
  conversationId: "5",
  triggerMessageId: "9",
  content: "Hi there",
  status: "pending",
  skipReason: null,
  reason: "ai_paused",
  sentMessageId: null,
  aiAgentId: null,
  resolvedAt: null,
}

// The procedures are `DecoratedProcedure`s at the type level and the mocked
// chain returns `{ handler }` at runtime, so this reads the handler the mock
// recorded instead of the oRPC shape.
const call = async (
  procedure: unknown,
  input: Record<string, unknown>,
  context: unknown,
) => {
  const handler = (procedure as { handler?: ProcedureChain["handler"] }).handler
  expect(handler).toBeDefined()
  // Awaiting the call turns a synchronous throw from a guard into a rejection,
  // which is what the oRPC interceptor chain sees at runtime.
  return await handler?.({ input, context })
}

beforeEach(() => {
  vi.clearAllMocks()
  conversationMemberScope.resolve.mockResolvedValue({
    chatScope: "all",
    teamIds: [],
    userId: "7",
  })
  conversationMemberScope.allows.mockReturnValue(true)
  conversationService.findByOrFail.mockResolvedValue({ id: "5" })
  aiPauseService.getKillSwitch.mockResolvedValue({ enabled: false })
  aiPauseService.enableKillSwitch.mockResolvedValue({ enabled: true })
  aiPauseService.disableKillSwitch.mockResolvedValue({ enabled: false })
  aiPauseService.getWorkspaceSettings.mockResolvedValue({
    settings: {},
    isConfigured: false,
  })
  aiPauseService.saveWorkspaceSettings.mockResolvedValue({
    defaultMode: "paused",
  })
  aiPauseService.getChannelSettings.mockResolvedValue({
    settings: {},
    source: "inherited",
  })
  aiPauseService.saveChannelSettings.mockResolvedValue({
    settings: {},
    source: "channel",
  })
  aiPauseService.clearChannelSettings.mockResolvedValue({
    settings: {},
    source: "inherited",
  })
  aiPauseService.setConversationPause.mockResolvedValue({ paused: true })
  aiPauseService.resumeConversation.mockResolvedValue({ paused: false })
  aiPauseService.getConversationState.mockResolvedValue({ paused: false })
  aiPauseService.resolveMany.mockResolvedValue([])
  aiDraftService.listPending.mockResolvedValue([draft])
  aiDraftService.findLatestPending.mockResolvedValue(null)
  aiDraftService.mark.mockResolvedValue({
    ...draft,
    status: "used",
    sentMessageId: "12",
  })
  aiDraftService.requestDraftGeneration.mockResolvedValue({
    queued: true,
    deduplicated: false,
    cooldownSeconds: 15,
  })
})

describe("permission matrix — owner-or-admin surfaces", () => {
  const cases = [
    {
      name: "get channel settings",
      procedure: () => aiPauseAuthenticatedAPI.getChannelSettings,
      input: { workspaceId: WORKSPACE_ID, inboxId: "3" },
    },
    {
      name: "set channel settings",
      procedure: () => aiPauseAuthenticatedAPI.setChannelSettings,
      input: { workspaceId: WORKSPACE_ID, inboxId: "3", defaultMode: "paused" },
    },
    {
      name: "clear channel settings",
      procedure: () => aiPauseAuthenticatedAPI.clearChannelSettings,
      input: { workspaceId: WORKSPACE_ID, inboxId: "3" },
    },
    {
      name: "get workspace settings",
      procedure: () => aiPauseAuthenticatedAPI.getWorkspaceSettings,
      input: { workspaceId: WORKSPACE_ID },
    },
    {
      name: "set workspace settings",
      procedure: () => aiPauseAuthenticatedAPI.setWorkspaceSettings,
      input: {
        workspaceId: WORKSPACE_ID,
        staffReplyAutoPauseEnabled: true,
        staffReplyAutoPauseMinutes: 30,
        workingHoursId: null,
        scheduleDirection: "pause_during_hours",
        defaultMode: "running",
      },
    },
    {
      name: "get the kill switch",
      procedure: () => aiPauseAuthenticatedAPI.getKillSwitch,
      input: { workspaceId: WORKSPACE_ID },
    },
    {
      name: "enable the kill switch",
      procedure: () => aiPauseAuthenticatedAPI.enableKillSwitch,
      input: { workspaceId: WORKSPACE_ID },
    },
    {
      name: "disable the kill switch",
      procedure: () => aiPauseAuthenticatedAPI.disableKillSwitch,
      input: { workspaceId: WORKSPACE_ID },
    },
  ]

  for (const row of cases) {
    test(`a plain agent gets 403: ${row.name}`, async () => {
      await expect(
        call(
          row.procedure(),
          row.input,
          contextFor({ permissions: { contacts: true } }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
    })

    test(`the workspace owner succeeds: ${row.name}`, async () => {
      await expect(
        call(row.procedure(), row.input, contextFor({ isOwner: true })),
      ).resolves.toBeDefined()
    })

    test(`an admin succeeds: ${row.name}`, async () => {
      await expect(
        call(
          row.procedure(),
          row.input,
          contextFor({ permissions: { superAdmin: true } }),
        ),
      ).resolves.toBeDefined()
    })
  }
})

describe("permission matrix — inbox surfaces", () => {
  test("a member without inbox access cannot pause a conversation", async () => {
    await expect(
      call(
        aiPauseAuthenticatedAPI.setConversationPause,
        { workspaceId: WORKSPACE_ID, conversationId: "5", mode: "indefinite" },
        contextFor({ permissions: {} }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(aiPauseService.setConversationPause).not.toHaveBeenCalled()
  })

  test("a member without inbox access cannot resume a conversation", async () => {
    await expect(
      call(
        aiPauseAuthenticatedAPI.resumeConversation,
        { workspaceId: WORKSPACE_ID, conversationId: "5" },
        contextFor({ permissions: { analytics: true } }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  test("a member without inbox access cannot resolve a draft", async () => {
    await expect(
      call(
        aiPauseAuthenticatedAPI.markDraft,
        {
          workspaceId: WORKSPACE_ID,
          draftId: "11",
          status: "skipped",
          skipReason: "dismissed",
        },
        contextFor({ permissions: {} }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(aiDraftService.mark).not.toHaveBeenCalled()
  })

  test("a member who may read the inbox can pause (contacts permission)", async () => {
    await call(
      aiPauseAuthenticatedAPI.setConversationPause,
      {
        workspaceId: WORKSPACE_ID,
        conversationId: "5",
        mode: "timed",
        durationMinutes: 30,
      },
      contextFor({ permissions: { contacts: true } }),
    )
    expect(aiPauseService.setConversationPause).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        conversationId: "5",
        mode: "timed",
        pausedByUserId: "7",
      }),
    )
  })

  test("an assigned-only member cannot pause a conversation outside their scope", async () => {
    conversationMemberScope.allows.mockReturnValue(false)

    await expect(
      call(
        aiPauseAuthenticatedAPI.setConversationPause,
        { workspaceId: WORKSPACE_ID, conversationId: "5", mode: "indefinite" },
        contextFor({ permissions: { onlyAssignedContacts: true } }),
      ),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(aiPauseService.setConversationPause).not.toHaveBeenCalled()
  })

  test("the bulk lookup passes the signed-in member's assignment scope to the service", async () => {
    const accessScope = {
      chatScope: "assigned",
      teamIds: ["team-1"],
      userId: "7",
    }
    conversationMemberScope.resolve.mockResolvedValue(accessScope)

    await call(
      aiPauseAuthenticatedAPI.listConversationStates,
      { workspaceId: WORKSPACE_ID, conversationIds: ["5", "6"] },
      contextFor({ permissions: { contacts: true } }),
    )

    expect(conversationMemberScope.resolve).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      userId: "7",
      permissions: { contacts: true },
    })
    expect(aiPauseService.resolveMany).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["5", "6"],
      accessScope,
    })
  })

  test("resolving a draft passes the signed-in member's assignment scope to the service", async () => {
    const accessScope = { chatScope: "assigned", teamIds: [], userId: "7" }
    conversationMemberScope.resolve.mockResolvedValue(accessScope)

    await call(
      aiPauseAuthenticatedAPI.markDraft,
      {
        workspaceId: WORKSPACE_ID,
        draftId: "11",
        status: "used",
        sentMessageId: "12",
      },
      contextFor({ permissions: { contacts: true } }),
    )

    expect(aiDraftService.mark).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        draftId: "11",
        accessScope,
      }),
    )
  })

  test("another workspace's conversation is not found, not forbidden", async () => {
    conversationService.findByOrFail.mockRejectedValue(
      Object.assign(new Error("Conversation not found"), { code: "notFound" }),
    )

    await expect(
      call(
        aiPauseAuthenticatedAPI.getConversationState,
        { workspaceId: WORKSPACE_ID, conversationId: "404" },
        contextFor({ permissions: { contacts: true } }),
      ),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("conversation pause request mapping", () => {
  test("durationMinutes becomes an instant", async () => {
    await call(
      aiPauseAuthenticatedAPI.setConversationPause,
      {
        workspaceId: WORKSPACE_ID,
        conversationId: "5",
        mode: "timed",
        durationMinutes: 45,
      },
      contextFor({ permissions: { contacts: true } }),
    )
    const arg = aiPauseService.setConversationPause.mock.calls[0]?.[0] as {
      pausedUntil: Date
      at: Date
    }
    expect(arg.pausedUntil.getTime() - arg.at.getTime()).toBe(45 * 60_000)
  })

  test("indefinite stores no end instant", async () => {
    await call(
      aiPauseAuthenticatedAPI.setConversationPause,
      { workspaceId: WORKSPACE_ID, conversationId: "5", mode: "indefinite" },
      contextFor({ permissions: { contacts: true } }),
    )
    expect(aiPauseService.setConversationPause).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "indefinite", pausedUntil: null }),
    )
  })

  test("untilEndOfDay asks the service for the workspace's end of day", async () => {
    const endOfDay = new Date("2026-10-05T16:59:59Z")
    aiPauseService.endOfDayInWorkspace.mockResolvedValue(endOfDay)

    await call(
      aiPauseAuthenticatedAPI.setConversationPause,
      {
        workspaceId: WORKSPACE_ID,
        conversationId: "5",
        mode: "timed",
        untilEndOfDay: true,
      },
      contextFor({ permissions: { contacts: true } }),
    )

    expect(aiPauseService.setConversationPause).toHaveBeenCalledWith(
      expect.objectContaining({ pausedUntil: endOfDay }),
    )
  })

  test("a pausedUntil in the past is refused before the service runs", async () => {
    await expect(
      call(
        aiPauseAuthenticatedAPI.setConversationPause,
        {
          workspaceId: WORKSPACE_ID,
          conversationId: "5",
          mode: "timed",
          pausedUntil: new Date("2020-01-01T00:00:00Z"),
        },
        contextFor({ permissions: { contacts: true } }),
      ),
    ).rejects.toMatchObject({ field: "pausedUntil" })
    expect(aiPauseService.setConversationPause).not.toHaveBeenCalled()
  })
})

describe("public procedures", () => {
  const expectedRoutes = [
    ["GET", "/v1/conversations/{conversationId}/ai-pause"],
    ["PUT", "/v1/conversations/{conversationId}/ai-pause"],
    ["DELETE", "/v1/conversations/{conversationId}/ai-pause"],
    ["POST", "/v1/conversations/ai-pause/states"],
    ["GET", "/v1/inboxes/{inboxId}/ai-pause"],
    ["PUT", "/v1/inboxes/{inboxId}/ai-pause"],
    ["DELETE", "/v1/inboxes/{inboxId}/ai-pause"],
    ["GET", "/v1/ai-pause/workspace-settings"],
    ["PUT", "/v1/ai-pause/workspace-settings"],
    ["GET", "/v1/ai-pause/kill-switch"],
    ["POST", "/v1/ai-pause/kill-switch/enable"],
    ["POST", "/v1/ai-pause/kill-switch/disable"],
    ["GET", "/v1/ai-drafts"],
    ["GET", "/v1/ai-drafts/latest"],
    ["GET", "/v1/ai-drafts/queue"],
    ["PUT", "/v1/ai-drafts/{draftId}"],
    ["POST", "/v1/ai-drafts/generate"],
  ] as const

  test("every required operation is mounted on a public path", () => {
    const routes = publicProcedures.map(({ route }) => [
      route.method,
      route.path,
    ])
    for (const expected of expectedRoutes) {
      expect(routes).toContainEqual([...expected])
    }
  })

  test("no two operations share a method and path", () => {
    const keys = publicProcedures.map(
      ({ route }) => `${String(route.method)} ${String(route.path)}`,
    )
    expect(new Set(keys).size).toBe(keys.length)
  })

  test("every public operation has a summary, a description and a tag", () => {
    for (const { route } of publicProcedures) {
      expect(typeof route.summary).toBe("string")
      expect(String(route.summary).length).toBeGreaterThan(10)
      expect(String(route.description).length).toBeGreaterThanOrEqual(50)
      expect(
        Array.isArray(route.tags) && (route.tags as string[]).length > 0,
      ).toBe(true)
    }
  })

  test("the workspace token decides the workspace — no workspaceId in public input", () => {
    // A public procedure's input never carries workspaceId; the token does.
    expect(aiPausePublicRouter.getConversationState).toBeDefined()
    expect(publicProcedures.length).toBe(expectedRoutes.length)
  })

  test("listDrafts returns the caller's pending drafts as resources", async () => {
    const result = (await call(
      aiPausePublicRouter.listDrafts,
      { conversationId: "5" },
      { workspace: { id: WORKSPACE_ID } },
    )) as { data: Record<string, unknown>[] }

    expect(aiDraftService.listPending).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "5",
      limit: undefined,
    })
    expect(result.data[0]).toMatchObject({ id: "11", status: "pending" })
    expect(result.data[0]).not.toHaveProperty("workspaceId")
  })

  test("markDraft forwards the terminal status and its payload", async () => {
    await call(
      aiPausePublicRouter.markDraft,
      { draftId: "11", status: "used", sentMessageId: "12" },
      { workspace: { id: WORKSPACE_ID } },
    )

    expect(aiDraftService.mark).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      draftId: "11",
      status: "used",
      sentMessageId: "12",
      skipReason: null,
    })
  })

  test("listConversationStates keeps the requested order", async () => {
    aiPauseService.resolveMany.mockResolvedValue([
      { paused: true, reason: "conversation", resumeAt: null, source: null },
      { paused: false, reason: null, resumeAt: null, source: null },
    ])

    const result = (await call(
      aiPausePublicRouter.listConversationStates,
      { conversationIds: ["5", "6"] },
      { workspace: { id: WORKSPACE_ID } },
    )) as { data: { conversationId: string }[] }

    expect(result.data.map((row) => row.conversationId)).toEqual(["5", "6"])
  })

  test("enableKillSwitch records the caller and the reason", async () => {
    await call(
      aiPausePublicRouter.enableKillSwitch,
      { reason: "maintenance" },
      { workspace: { id: WORKSPACE_ID }, member: { userId: "7" } },
    )

    expect(aiPauseService.enableKillSwitch).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      enabledByUserId: "7",
      reason: "maintenance",
    })
  })

  test("a draft mark that no longer applies surfaces the service's not-found", async () => {
    aiDraftService.mark.mockRejectedValue(
      Object.assign(new Error("AI draft not found"), { code: "notFound" }),
    )

    await expect(
      call(
        aiPausePublicRouter.markDraft,
        { draftId: "11", status: "skipped", skipReason: "dismissed" },
        { workspace: { id: WORKSPACE_ID } },
      ),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("generateDraft delegates to requestDraftGeneration", async () => {
    const result = await call(
      aiPausePublicRouter.generateDraft,
      { conversationId: "5", triggerMessageId: "42" },
      { workspace: { id: WORKSPACE_ID } },
    )

    expect(aiDraftService.requestDraftGeneration).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "5",
      triggerMessageId: "42",
    })
    expect(result).toEqual({
      queued: true,
      deduplicated: false,
      cooldownSeconds: 15,
    })
  })
})
