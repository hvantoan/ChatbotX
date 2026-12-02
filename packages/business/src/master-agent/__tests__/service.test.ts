import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  MASTER_AGENT_PENDING_ACTION_TTL_MS,
  MASTER_AGENT_TIMEZONE,
  masterAgentService,
} from "../service"

const mocks = vi.hoisted(() => ({
  findFirstMessage: vi.fn(),
  findManyMessage: vi.fn(),
  findFirstConfig: vi.fn(),
  findManyPendingAction: vi.fn(),
  findManyTrace: vi.fn(),
  findFirstPendingAction: vi.fn(),
  findFirstAiDefaults: vi.fn(),
  findManyIntegration: vi.fn(),
  insertValues: [] as Record<string, unknown>[],
  insertReturning: vi.fn(),
  insertOnConflict: vi.fn(),
  updates: [] as { set: Record<string, unknown>; where: unknown }[],
  updateReturning: [] as Record<string, unknown>[][],
  queueAdd: vi.fn(),
}))

vi.mock("@inboxos.io/database/client", () => {
  const db = {
    query: {
      masterAgentMessageModel: {
        findFirst: mocks.findFirstMessage,
        findMany: mocks.findManyMessage,
      },
      masterAgentConfigModel: { findFirst: mocks.findFirstConfig },
      masterAgentPendingActionModel: {
        findMany: mocks.findManyPendingAction,
        findFirst: mocks.findFirstPendingAction,
      },
      masterAgentTurnTraceModel: { findMany: mocks.findManyTrace },
      workspaceAiDefaultsModel: { findFirst: mocks.findFirstAiDefaults },
      integrationModel: { findMany: mocks.findManyIntegration },
    },
    transaction: (callback: (tx: unknown) => Promise<unknown>) => callback(db),
    insert: () => ({
      values: (value: Record<string, unknown>) => {
        mocks.insertValues.push(value)
        return {
          returning: mocks.insertReturning,
          onConflictDoUpdate: mocks.insertOnConflict,
        }
      },
    }),
    update: () => ({
      set: (setValue: Record<string, unknown>) => ({
        where: (whereValue: unknown) => {
          mocks.updates.push({ set: setValue, where: whereValue })
          const returningRows = mocks.updateReturning.shift() ?? []
          // Drizzle's update builder is itself a promise when awaited without
          // `.returning()`: model it as one, with the method attached.
          return Object.assign(Promise.resolve(undefined), {
            returning: () => Promise.resolve(returningRows),
          })
        },
      }),
    }),
  }
  return {
    db,
    and: (...args: unknown[]) => ({ __and: args }),
    eq: (left: unknown, right: unknown) => ({ __eq: [left, right] }),
    gt: (left: unknown, right: unknown) => ({ __gt: [left, right] }),
    lt: (left: unknown, right: unknown) => ({ __lt: [left, right] }),
  }
})

vi.mock("@inboxos.io/database/schema", () => ({
  masterAgentMessageModel: {
    id: "MasterAgentMessage.id",
    workspaceId: "MasterAgentMessage.workspaceId",
    sessionId: "MasterAgentMessage.sessionId",
    role: "MasterAgentMessage.role",
    content: "MasterAgentMessage.content",
    status: "MasterAgentMessage.status",
    createdAt: "MasterAgentMessage.createdAt",
  },
  masterAgentConfigModel: {
    id: "MasterAgentConfig.id",
    workspaceId: "MasterAgentConfig.workspaceId",
    enabled: "MasterAgentConfig.enabled",
    autoApproveDiff: "MasterAgentConfig.autoApproveDiff",
    prompt: "MasterAgentConfig.prompt",
    llmModels: "MasterAgentConfig.models",
    classifyModels: "MasterAgentConfig.classifyModels",
  },
  workspaceAiDefaultsModel: {
    id: "WorkspaceAiDefaults.id",
    workspaceId: "WorkspaceAiDefaults.workspaceId",
    classifyModels: "WorkspaceAiDefaults.classifyModels",
    llmModels: "WorkspaceAiDefaults.llmModels",
  },
  integrationModel: {
    workspaceId: "Integration.workspaceId",
    integrationType: "Integration.integrationType",
  },
  masterAgentPendingActionModel: {
    id: "MasterAgentPendingAction.id",
    workspaceId: "MasterAgentPendingAction.workspaceId",
    sessionId: "MasterAgentPendingAction.sessionId",
    status: "MasterAgentPendingAction.status",
    expiresAt: "MasterAgentPendingAction.expiresAt",
    createdAt: "MasterAgentPendingAction.createdAt",
  },
  masterAgentTurnTraceModel: {
    messageId: "MasterAgentTurnTrace.messageId",
    workspaceId: "MasterAgentTurnTrace.workspaceId",
    sessionId: "MasterAgentTurnTrace.sessionId",
  },
}))

vi.mock("@inboxos.io/worker-config", () => ({
  AIJobAction: { processMasterAgent: "processMasterAgent" },
  aiAgentQueue: { add: mocks.queueAdd },
}))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.insertValues.length = 0
  mocks.updates.length = 0
  mocks.updateReturning.length = 0
  mocks.insertReturning
    .mockResolvedValueOnce([{ id: "u-1" }])
    .mockResolvedValueOnce([{ id: "a-1" }])
  mocks.findManyMessage.mockResolvedValue([
    {
      id: "u-1",
      role: "user",
      content: "hi",
      status: "completed",
      createdById: "member-1",
      createdByTokenId: null,
      createdAt: new Date("2026-11-26T10:00:00.000Z"),
    },
  ])
  mocks.findManyPendingAction.mockResolvedValue([])
  mocks.findManyTrace.mockResolvedValue([])
  // The session owner is read with an ascending findFirst; by default it is
  // the oldest row the test seeded for the session.
  mocks.findFirstMessage.mockImplementation(
    async () => (await mocks.findManyMessage())?.[0],
  )
})

describe("sendMessage", () => {
  test("inserts user and pending assistant rows, queues the turn with member identity", async () => {
    await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: "member-1",
      tokenId: null,
      message: "  hello there  ",
      sessionId: null,
    })

    expect(mocks.insertValues[0]).toMatchObject({
      workspaceId: "ws-1",
      role: "user",
      content: "hello there",
      status: "completed",
      createdById: "member-1",
      createdByTokenId: null,
    })
    expect(mocks.insertValues[1]).toMatchObject({
      role: "assistant",
      content: "",
      status: "pending",
    })
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      "processMasterAgent",
      expect.objectContaining({
        data: expect.objectContaining({
          workspaceId: "ws-1",
          messageId: "a-1",
          memberId: "member-1",
          tokenId: null,
        }),
      }),
      { jobId: "master-agent-a-1", attempts: 1 },
    )
  })

  test("the returned session is read with the caller's own identity, not anonymously", async () => {
    // Regression: the read path binds a member session to its owner, so the
    // session rows report `createdById` — passing no viewer identity to the
    // final `getSession` would throw "Session not found" after the write and
    // leave the queued turn orphaned.
    mocks.findManyMessage.mockResolvedValue([
      {
        id: "u-1",
        role: "user",
        content: "hi",
        status: "completed",
        createdById: "member-1",
        createdAt: new Date("2026-11-26T10:00:00.000Z"),
      },
    ])

    const view = await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: "member-1",
      tokenId: null,
      message: "hi",
      sessionId: null,
    })

    expect(view.messages).toHaveLength(1)
  })

  test("another member cannot continue someone else's session", async () => {
    mocks.findFirstMessage.mockResolvedValue({
      id: "m-1",
      createdById: "member-1",
    })

    await expect(
      masterAgentService.sendMessage({
        workspaceId: "ws-1",
        memberId: "member-2",
        message: "hi",
        sessionId: "s-1",
      }),
    ).rejects.toThrow("Session not found")
    expect(mocks.insertValues).toHaveLength(0)
  })

  test("a superAdmin may continue another member's session", async () => {
    mocks.findFirstMessage.mockResolvedValue({
      id: "m-1",
      createdById: "member-1",
    })

    await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: "admin-1",
      viewerIsSuperAdmin: true,
      message: "hi",
      sessionId: "s-1",
    })

    expect(mocks.insertValues).toHaveLength(2)
  })

  test("token-originated chats pass the token id into the job", async () => {
    mocks.findManyMessage.mockResolvedValue([
      {
        id: "u-1",
        role: "user",
        content: "hi",
        status: "completed",
        createdById: null,
        createdByTokenId: "tok-1",
        createdAt: new Date("2026-11-26T10:00:00.000Z"),
      },
    ])

    await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: null,
      tokenId: "tok-1",
      message: "hi",
      sessionId: null,
    })

    expect(mocks.insertValues[0]).toMatchObject({
      createdById: null,
      createdByTokenId: "tok-1",
    })
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      "processMasterAgent",
      expect.objectContaining({
        data: expect.objectContaining({ tokenId: "tok-1", memberId: null }),
      }),
      expect.anything(),
    )
  })

  test("another token cannot continue a token-owned session", async () => {
    mocks.findFirstMessage.mockResolvedValue({
      id: "m-1",
      createdById: null,
      createdByTokenId: "tok-1",
    })

    await expect(
      masterAgentService.sendMessage({
        workspaceId: "ws-1",
        memberId: null,
        tokenId: "tok-2",
        message: "hi",
        sessionId: "s-1",
      }),
    ).rejects.toThrow("Session not found")
    expect(mocks.insertValues).toHaveLength(0)
  })

  test("the same token can continue its own token-owned session", async () => {
    mocks.findFirstMessage.mockResolvedValue({
      id: "m-1",
      createdById: null,
      createdByTokenId: "tok-1",
    })
    mocks.findManyMessage.mockResolvedValue([
      {
        id: "u-1",
        role: "user",
        content: "hi",
        status: "completed",
        createdById: null,
        createdByTokenId: "tok-1",
        createdAt: new Date("2026-11-26T10:00:00.000Z"),
      },
    ])

    await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: null,
      tokenId: "tok-1",
      message: "hi",
      sessionId: "s-1",
    })

    expect(mocks.insertValues).toHaveLength(2)
  })

  test("a new turn expires the session's unanswered pending actions first", async () => {
    mocks.findFirstMessage.mockResolvedValue({
      id: "u-0",
      createdById: "member-1",
      createdByTokenId: null,
    })

    await masterAgentService.sendMessage({
      workspaceId: "ws-1",
      memberId: "member-1",
      tokenId: null,
      message: "next question",
      sessionId: "s-existing",
    })

    // The first UPDATE of the call is the expiry sweep on the session's
    // pending rows — before the insert of the new turn.
    const expiry = mocks.updates[0]
    expect(expiry?.set).toEqual({ status: "expired" })
    const where = JSON.stringify(expiry?.where)
    expect(where).toContain("pending")
    expect(where).toContain("s-existing")
  })

  test("an empty message is a validation error before any write", async () => {
    await expect(
      masterAgentService.sendMessage({
        workspaceId: "ws-1",
        memberId: "m-1",
        tokenId: null,
        message: "   ",
        sessionId: null,
      }),
    ).rejects.toThrow()
    expect(mocks.insertValues).toHaveLength(0)
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("an unknown session id is a 404", async () => {
    mocks.findFirstMessage.mockResolvedValue(undefined)

    await expect(
      masterAgentService.sendMessage({
        workspaceId: "ws-1",
        memberId: "m-1",
        tokenId: null,
        message: "hi",
        sessionId: "s-missing",
      }),
    ).rejects.toThrow()
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })
})

describe("getSession visibility", () => {
  const tokenOwnedRows = [
    {
      id: "u-1",
      role: "user",
      content: "hi",
      status: "completed",
      createdById: null,
      createdByTokenId: "tok-1",
      createdAt: new Date("2026-11-26T10:00:00.000Z"),
    },
  ]

  test("another token cannot read a token-owned session", async () => {
    mocks.findManyMessage.mockResolvedValue(tokenOwnedRows)

    await expect(
      masterAgentService.getSession({
        workspaceId: "ws-1",
        sessionId: "s-1",
        viewerTokenId: "tok-2",
      }),
    ).rejects.toThrow("Session not found")
  })

  test("the owning token can read its own session", async () => {
    mocks.findManyMessage.mockResolvedValue(tokenOwnedRows)

    const view = await masterAgentService.getSession({
      workspaceId: "ws-1",
      sessionId: "s-1",
      viewerTokenId: "tok-1",
    })

    expect(view.sessionId).toBe("s-1")
  })

  test("the owner is the session's first message, not the oldest row of the loaded window", async () => {
    // A long session: the newest-message window starts at a superAdmin's row,
    // but the member who started the session still owns it.
    mocks.findManyMessage.mockResolvedValue([
      { ...tokenOwnedRows[0], createdById: "admin-1", createdByTokenId: null },
    ])
    mocks.findFirstMessage.mockResolvedValue({
      createdById: "member-1",
      createdByTokenId: null,
    })

    const view = await masterAgentService.getSession({
      workspaceId: "ws-1",
      sessionId: "s-1",
      viewerMemberId: "member-1",
    })

    expect(view.sessionId).toBe("s-1")
  })

  test("an ownerless session fails closed for ordinary callers", async () => {
    mocks.findManyMessage.mockResolvedValue([
      {
        ...tokenOwnedRows[0],
        createdByTokenId: null,
      },
    ])

    await expect(
      masterAgentService.getSession({
        workspaceId: "ws-1",
        sessionId: "s-1",
        viewerMemberId: "member-1",
      }),
    ).rejects.toThrow("Session not found")
  })
})

describe("config", () => {
  test("getConfigView reports configured=false without a row", async () => {
    mocks.findFirstConfig.mockResolvedValue(undefined)

    const view = await masterAgentService.getConfigView({ workspaceId: "ws-1" })

    expect(view).toEqual({
      configured: false,
      enabled: false,
      autoApproveDiff: false,
      prompt: null,
      llmModels: [],
      classifyModels: [],
      effectiveLlmModels: [],
      effectiveClassifyModels: [],
    })
  })

  test("getConfigView maps a stored row", async () => {
    mocks.findFirstConfig.mockResolvedValue({
      enabled: true,
      autoApproveDiff: true,
      prompt: "custom",
      llmModels: [{ provider: "openai", model: "gpt-x" }],
      classifyModels: [],
    })

    const view = await masterAgentService.getConfigView({ workspaceId: "ws-1" })

    expect(view).toMatchObject({
      configured: true,
      enabled: true,
      autoApproveDiff: true,
      prompt: "custom",
    })
  })

  test("upsertConfig writes the row on the workspace conflict key", async () => {
    mocks.findFirstConfig.mockResolvedValue({
      enabled: true,
      autoApproveDiff: false,
      prompt: null,
      llmModels: [{ provider: "openai", model: "gpt-x" }],
      classifyModels: [],
    })

    await masterAgentService.upsertConfig({
      workspaceId: "ws-1",
      enabled: true,
      autoApproveDiff: false,
      prompt: null,
      llmModels: [{ provider: "openai", model: "gpt-x" }],
      classifyModels: [],
    })

    expect(mocks.insertValues.at(-1)).toMatchObject({
      workspaceId: "ws-1",
      enabled: true,
    })
    expect(mocks.insertOnConflict).toHaveBeenCalledWith({
      target: "MasterAgentConfig.workspaceId",
      set: expect.objectContaining({ enabled: true }),
    })
  })

  test("an enabled agent cannot be saved without a resolvable model", async () => {
    mocks.findFirstAiDefaults.mockResolvedValue(null)
    await expect(
      masterAgentService.upsertConfig({
        workspaceId: "ws-1",
        enabled: true,
        autoApproveDiff: false,
        prompt: null,
        llmModels: [],
        classifyModels: [],
      }),
    ).rejects.toThrow("needs a reply model")
    expect(mocks.insertValues).toHaveLength(0)
  })

  test("a disabled agent may keep an empty model list", async () => {
    mocks.findFirstConfig.mockResolvedValue({
      enabled: false,
      autoApproveDiff: false,
      prompt: null,
      llmModels: [],
      classifyModels: [],
    })

    await masterAgentService.upsertConfig({
      workspaceId: "ws-1",
      enabled: false,
      autoApproveDiff: false,
      prompt: null,
      llmModels: [],
      classifyModels: [],
    })

    expect(mocks.insertValues.at(-1)).toMatchObject({ enabled: false })
  })
})

describe("createPendingAction", () => {
  test("freezes the execution shape, policy and expiry into the row", async () => {
    const row = {
      id: "pa-1",
      sessionId: "s-1",
      operationId: "broadcasts.schedule",
      args: { id: "b-1" },
      policy: "confirm_outbound",
      currentState: null,
      status: "pending",
      result: null,
      decidedById: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + MASTER_AGENT_PENDING_ACTION_TTL_MS),
      execution: {
        method: "POST",
        baseUrl: "https://api.example.com",
        pathTemplate: "/v1/broadcasts/{id}/schedule",
        pathParamNames: ["id"],
        queryParamNames: [],
        bodyParamNames: [],
        toolName: "broadcasts_schedule",
      },
    }
    mocks.insertReturning.mockReset()
    mocks.insertReturning.mockResolvedValue([row])

    const view = await masterAgentService.createPendingAction({
      workspaceId: "ws-1",
      sessionId: "s-1",
      messageId: "a-1",
      operationId: "broadcasts.schedule",
      args: { id: "b-1" },
      policy: "confirm_outbound",
      currentState: null,
      execution: row.execution as never,
    })

    expect(view).toMatchObject({
      id: "pa-1",
      operationId: "broadcasts.schedule",
      toolName: "broadcasts_schedule",
      status: "pending",
    })
    expect(view.resourcePath).toBe("/broadcasts/b-1/edit")
  })
})

describe("claimPendingActionForExecution", () => {
  test("the claim is a conditional update on status=pending and expiry in the future", async () => {
    mocks.updateReturning.push([{ id: "pa-1", status: "approved" }])

    const row = await masterAgentService.claimPendingActionForExecution({
      workspaceId: "ws-1",
      actionId: "pa-1",
      decidedById: "m-9",
    })

    expect(row).toMatchObject({ id: "pa-1" })
    const claim = mocks.updates.at(-1)
    expect(claim?.set).toMatchObject({
      status: "approved",
      decidedById: "m-9",
    })
    // The single-winner guard: both the pending-status and the expiry
    // predicates land in one UPDATE's WHERE, so a loser of the race gets
    // zero rows back.
    const where = JSON.stringify(claim?.where)
    expect(where).toContain("pending")
    expect(where).toContain("__gt")
  })

  test("a lost race returns null — the caller refuses to execute twice", async () => {
    mocks.updateReturning.push([])

    const row = await masterAgentService.claimPendingActionForExecution({
      workspaceId: "ws-1",
      actionId: "pa-1",
      decidedById: "m-9",
    })

    expect(row).toBeNull()
  })

  test("another member cannot claim an action from a foreign session", async () => {
    mocks.findFirstPendingAction.mockResolvedValue({ sessionId: "s-1" })
    mocks.findFirstMessage.mockResolvedValue({
      id: "u-0",
      createdById: "member-1",
      createdByTokenId: null,
    })
    mocks.updateReturning.push([{ id: "pa-1", status: "approved" }])

    await expect(
      masterAgentService.claimPendingActionForExecution({
        workspaceId: "ws-1",
        actionId: "pa-1",
        decidedById: "member-2",
        viewerMemberId: "member-2",
      }),
    ).rejects.toThrow("Session not found")
    expect(mocks.updates).toHaveLength(0)
  })
})

describe("rejectPendingAction", () => {
  test("an already-decided action reports the conflict", async () => {
    mocks.updateReturning.push([])

    await expect(
      masterAgentService.rejectPendingAction({
        workspaceId: "ws-1",
        actionId: "pa-1",
        decidedById: "m-9",
      }),
    ).rejects.toThrow()
  })

  test("a win marks the action rejected with the decider", async () => {
    mocks.updateReturning.push([
      {
        id: "pa-1",
        sessionId: "s-1",
        operationId: "broadcasts.schedule",
        args: {},
        policy: "confirm_diff",
        currentState: null,
        status: "rejected",
        result: null,
        decidedById: "m-9",
        createdAt: new Date(),
        expiresAt: new Date(),
        execution: null,
      },
    ])

    const view = await masterAgentService.rejectPendingAction({
      workspaceId: "ws-1",
      actionId: "pa-1",
      decidedById: "m-9",
    })

    expect(view.status).toBe("rejected")
    expect(mocks.updates.at(-1)?.set).toMatchObject({
      status: "rejected",
      decidedById: "m-9",
    })
  })
})

describe("timezone", () => {
  test("the master agent is pinned to Asia/Saigon", () => {
    expect(MASTER_AGENT_TIMEZONE).toBe("Asia/Saigon")
  })
})

describe("completeTurn trace", () => {
  const traceInput = {
    route: { name: "operate", decidedBy: "classify" },
    model: "gpt-x",
    provider: "openai",
    messages: [{ role: "user", content: "nhắc lịch K5" }],
    steps: [
      {
        stepNumber: 0,
        text: "",
        finishReason: "tool-calls",
        toolCalls: [
          {
            toolCallId: "call-1",
            toolName: "call_tool",
            args: {
              headers: { authorization: "Bearer abcdefgh12345678" },
              totalTokens: 7,
            },
            result: { ok: true },
          },
        ],
      },
    ],
    usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
    durationMs: 42,
  }

  test("stores the scrubbed trace beside the reply in one transaction", async () => {
    mocks.updateReturning.push([{ sessionId: "s-1" }])

    await masterAgentService.completeTurn({
      workspaceId: "ws-1",
      messageId: "a-1",
      content: "Đã tạo lịch.",
      status: "completed",
      trace: traceInput,
    })

    expect(mocks.updates[0]?.set).toMatchObject({
      content: "Đã tạo lịch.",
      status: "completed",
    })
    const row = mocks.insertValues.at(-1)
    expect(row).toMatchObject({
      workspaceId: "ws-1",
      sessionId: "s-1",
      messageId: "a-1",
    })
    const trace = row?.trace as {
      steps: Array<{
        toolCalls: Array<{ args: Record<string, unknown> }>
      }>
      messages: Array<{ content: string }>
    }
    expect(trace.steps[0]?.toolCalls[0]?.args).toMatchObject({
      headers: { authorization: "[redacted]" },
      totalTokens: 7,
    })
    expect(trace.messages[0]?.content).toBe("nhắc lịch K5")
    // A retried turn replaces its one trace row instead of duplicating it.
    expect(mocks.insertOnConflict).toHaveBeenCalledWith(
      expect.objectContaining({ target: "MasterAgentTurnTrace.messageId" }),
    )
  })

  test("writes no trace row when the turn carries none", async () => {
    mocks.updateReturning.push([{ sessionId: "s-1" }])

    await masterAgentService.completeTurn({
      workspaceId: "ws-1",
      messageId: "a-1",
      content: "",
      status: "failed",
    })

    expect(mocks.insertValues).toHaveLength(0)
  })

  test("skips the trace when the assistant row does not match", async () => {
    await masterAgentService.completeTurn({
      workspaceId: "ws-1",
      messageId: "a-missing",
      content: "",
      status: "failed",
      trace: traceInput,
    })

    expect(mocks.insertValues).toHaveLength(0)
  })
})

describe("getSession trace", () => {
  const assistantRow = {
    id: "a-1",
    role: "assistant",
    content: "done",
    status: "completed",
    createdById: "member-1",
    createdByTokenId: null,
    createdAt: new Date("2026-11-26T10:01:00.000Z"),
  }
  const userRow = {
    id: "u-1",
    role: "user",
    content: "hi",
    status: "completed",
    createdById: "member-1",
    createdByTokenId: null,
    createdAt: new Date("2026-11-26T10:00:00.000Z"),
  }
  const trace = {
    systemPromptVersion: "2026-11-27",
    route: { name: "chat", decidedBy: "classify" },
    model: "gpt-x",
    provider: "openai",
    messages: [],
    steps: [],
    usage: null,
    costUsd: null,
    stepCount: 0,
    durationMs: 5,
    errors: [],
  }

  test("attaches each assistant turn's trace and leaves user turns null", async () => {
    mocks.findManyMessage.mockResolvedValue([userRow, assistantRow])
    mocks.findManyTrace.mockResolvedValue([{ messageId: "a-1", trace }])

    const view = await masterAgentService.getSession({
      workspaceId: "ws-1",
      sessionId: "s-1",
      asSystem: true,
      withTrace: true,
    })

    expect(mocks.findManyTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: "ws-1",
          messageId: { in: ["a-1"] },
        },
      }),
    )
    const assistant = view.messages.find(
      (message) => message.role === "assistant",
    )
    const user = view.messages.find((message) => message.role === "user")
    expect(assistant?.trace).toEqual(trace)
    expect(user?.trace).toBeNull()
  })

  test("the worker's history read does not load any trace", async () => {
    mocks.findManyMessage.mockResolvedValue([userRow, assistantRow])

    await masterAgentService.getSession({
      workspaceId: "ws-1",
      sessionId: "s-1",
      asSystem: true,
    })

    expect(mocks.findManyTrace).not.toHaveBeenCalled()
  })

  test("a turn without a stored trace still reads as a null trace", async () => {
    mocks.findManyMessage.mockResolvedValue([userRow, assistantRow])

    const view = await masterAgentService.getSession({
      workspaceId: "ws-1",
      sessionId: "s-1",
      asSystem: true,
      withTrace: true,
    })

    const assistant = view.messages.find(
      (message) => message.role === "assistant",
    )
    expect(assistant?.trace).toBeNull()
  })
})
