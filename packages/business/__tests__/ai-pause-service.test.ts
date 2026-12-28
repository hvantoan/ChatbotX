import type { AiPauseSettingsModel } from "@inboxos.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const CONVERSATION_NOT_FOUND = /Conversation not found/
const INBOX_NOT_FOUND = /Inbox not found/
const WORKING_HOURS_NOT_FOUND = /Working hours not found/
const MINUTES_RANGE = /between 0 and/
const TIMED_PAUSE_NEEDS_END = /needs the instant it ends/

const mocks = vi.hoisted(() => ({
  findWorkspaceSettings: vi.fn(),
  findChannelSettings: vi.fn(),
  listChannels: vi.fn(),
  upsertWorkspace: vi.fn(),
  upsertChannel: vi.fn(),
  clearChannelOverrides: vi.fn(),
  setKillSwitch: vi.fn(),
  setPause: vi.fn(),
  markDraftPendingSkipped: vi.fn(),
  findConversationsByIds: vi.fn(),
  listWorkingHours: vi.fn(),
  findDateOverridesForSchedules: vi.fn(),
  findWorkingHoursById: vi.fn(),
  findWorkspace: vi.fn(),
  findInbox: vi.fn(),
  invalidateCacheByTags: vi.fn(),
  dispatchAuditRecord: vi.fn(),
  queueAdd: vi.fn(),
}))

vi.mock("@inboxos.io/worker-config", () => ({
  AIJobAction: { replyIfUnreplied: "replyIfUnreplied" },
  aiAgentQueue: { add: mocks.queueAdd },
}))

vi.mock("@inboxos.io/database/repositories", () => ({
  aiPauseSettingsRepository: {
    findWorkspace: mocks.findWorkspaceSettings,
    findChannel: mocks.findChannelSettings,
    listChannels: mocks.listChannels,
    upsertWorkspace: mocks.upsertWorkspace,
    upsertChannel: mocks.upsertChannel,
    clearChannelOverrides: mocks.clearChannelOverrides,
    setKillSwitch: mocks.setKillSwitch,
  },
  conversationAiPauseRepository: { setPause: mocks.setPause },
  aiDraftRepository: { markPendingSkipped: mocks.markDraftPendingSkipped },
}))
vi.mock("@inboxos.io/redis", () => ({
  withCache: (_key: string, fn: () => unknown, _options?: unknown) => fn(),
  invalidateCacheByTags: mocks.invalidateCacheByTags,
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findManyByIds: mocks.findConversationsByIds },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mocks.findWorkspace },
}))
vi.mock("../src/working-hours/service", () => ({
  workingHoursService: {
    listByWorkspace: mocks.listWorkingHours,
    findDateOverridesForSchedules: mocks.findDateOverridesForSchedules,
    findByIdOrFail: mocks.findWorkingHoursById,
  },
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: mocks.dispatchAuditRecord,
}))

const { aiPauseService } = await import("../src/ai-pause/service")

const WORKSPACE_ID = "ws-1"
const INBOX_ID = "inbox-1"
const OTHER_INBOX_ID = "inbox-2"
const NOW = new Date("2026-10-05T09:00:00Z")

const settingsRow = (
  overrides: Partial<AiPauseSettingsModel> = {},
): AiPauseSettingsModel => ({
  id: "aps-ws",
  createdAt: NOW,
  updatedAt: NOW,
  workspaceId: WORKSPACE_ID,
  inboxId: null,
  staffReplyAutoPauseEnabled: null,
  staffReplyAutoPauseMinutes: null,
  workingHoursId: null,
  scheduleDirection: null,
  defaultMode: null,
  killSwitchEnabled: false,
  killSwitchEnabledAt: null,
  killSwitchEnabledByUserId: null,
  killSwitchReason: null,
  ...overrides,
})

// A Conversation has no inbox column: the channel comes from the contact's
// most recently active contact-inbox, which the resolver loads with the row.
const conversationRow = (input: {
  id: string
  inboxId?: string
  aiPauseMode?:
    | "indefinite"
    | "timed"
    | "staff_reply"
    | "running_override"
    | null
  aiPausedUntil?: Date | null
  assignedUserId?: string | null
  assignedInboxTeamId?: string | null
  contactInboxes?: { id: string; inboxId: string; lastMessageAt: Date | null }[]
}) => ({
  id: input.id,
  aiPauseMode: input.aiPauseMode ?? null,
  aiPausedUntil: input.aiPausedUntil ?? null,
  aiPausedAt: null,
  aiPausedByUserId: null,
  assignedUserId: input.assignedUserId ?? null,
  assignedInboxTeamId: input.assignedInboxTeamId ?? null,
  contactInboxes: input.contactInboxes ?? [
    {
      id: `ci-${input.id}`,
      inboxId: input.inboxId ?? INBOX_ID,
      lastMessageAt: NOW,
    },
  ],
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findWorkspaceSettings.mockResolvedValue(null)
  mocks.findChannelSettings.mockResolvedValue(null)
  mocks.listChannels.mockResolvedValue([])
  mocks.findConversationsByIds.mockResolvedValue([])
  mocks.listWorkingHours.mockResolvedValue([])
  mocks.findDateOverridesForSchedules.mockResolvedValue(new Map())
  mocks.findWorkspace.mockResolvedValue({ id: WORKSPACE_ID, timezone: "UTC" })
  mocks.invalidateCacheByTags.mockResolvedValue(undefined)
  mocks.dispatchAuditRecord.mockResolvedValue(undefined)
})

describe("resolveMany — bulk read", () => {
  test("does one settings, one channel-settings and one conversation read, in input order", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ defaultMode: "running" }),
    )
    mocks.listChannels.mockResolvedValue([
      settingsRow({
        id: "aps-inbox-2",
        inboxId: OTHER_INBOX_ID,
        defaultMode: "paused",
      }),
    ])
    mocks.findConversationsByIds.mockResolvedValue([
      // Deliberately not in the order asked for.
      conversationRow({ id: "conv-3", inboxId: OTHER_INBOX_ID }),
      conversationRow({ id: "conv-2" }),
      conversationRow({
        id: "conv-1",
        aiPauseMode: "timed",
        aiPausedUntil: new Date("2026-10-05T10:00:00Z"),
      }),
    ])

    const states = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1", "conv-2", "conv-3"],
      at: NOW,
    })

    expect(mocks.findWorkspaceSettings).toHaveBeenCalledTimes(1)
    expect(mocks.listChannels).toHaveBeenCalledTimes(1)
    expect(mocks.findConversationsByIds).toHaveBeenCalledTimes(1)
    expect(mocks.listWorkingHours).not.toHaveBeenCalled()

    expect(states).toEqual([
      {
        paused: true,
        reason: "conversation",
        resumeAt: new Date("2026-10-05T10:00:00Z"),
        source: { level: "conversation", id: "conv-1" },
      },
      {
        paused: false,
        reason: null,
        resumeAt: null,
        source: { level: "workspace_default", id: "aps-ws" },
      },
      {
        paused: true,
        reason: "channel_default",
        resumeAt: null,
        source: { level: "channel_default", id: OTHER_INBOX_ID },
      },
    ])
  })

  test("an id that is not a conversation of the workspace keeps its slot", async () => {
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1" }),
    ])

    const states = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1", "conv-foreign"],
      at: NOW,
    })

    expect(states).toHaveLength(2)
    expect(states[1]).toEqual({
      paused: false,
      reason: null,
      resumeAt: null,
      source: null,
    })
  })

  test("an assigned-only member gets the neutral state for another member's conversation", async () => {
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({
        id: "conv-assigned",
        aiPauseMode: "indefinite",
        assignedUserId: "user-other",
      }),
    ])

    const [state] = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-assigned"],
      at: NOW,
      accessScope: {
        chatScope: "assigned",
        teamIds: [],
        userId: "user-me",
      },
    })

    expect(state).toEqual({
      paused: false,
      reason: null,
      resumeAt: null,
      source: null,
    })
  })

  test("an empty page issues no reads", async () => {
    expect(
      await aiPauseService.resolveMany({
        workspaceId: WORKSPACE_ID,
        conversationIds: [],
      }),
    ).toEqual([])
    expect(mocks.findConversationsByIds).not.toHaveBeenCalled()
  })

  test("one working-hours read serves every conversation of a scheduled inbox", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({
        workingHoursId: "wh-1",
        scheduleDirection: "pause_during_hours",
      }),
    )
    mocks.listWorkingHours.mockResolvedValue([
      {
        id: "wh-1",
        intervals: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
      },
    ])
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1" }),
      conversationRow({ id: "conv-2" }),
    ])

    const states = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1", "conv-2"],
      at: NOW,
    })

    expect(mocks.listWorkingHours).toHaveBeenCalledTimes(1)
    expect(mocks.findDateOverridesForSchedules).toHaveBeenCalledTimes(1)
    for (const state of states) {
      expect(state).toEqual({
        paused: true,
        reason: "schedule",
        resumeAt: new Date("2026-10-05T17:00:00Z"),
        source: { level: "schedule", id: "wh-1" },
      })
    }
  })

  test("the channel comes from the contact's most recently active connection", async () => {
    mocks.listChannels.mockResolvedValue([
      settingsRow({ id: "aps-old", inboxId: INBOX_ID, defaultMode: "paused" }),
      settingsRow({
        id: "aps-new",
        inboxId: OTHER_INBOX_ID,
        defaultMode: "running",
      }),
    ])
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({
        id: "conv-1",
        contactInboxes: [
          {
            id: "ci-1",
            inboxId: INBOX_ID,
            lastMessageAt: new Date("2026-10-01T00:00:00Z"),
          },
          {
            id: "ci-2",
            inboxId: OTHER_INBOX_ID,
            lastMessageAt: new Date("2026-10-04T00:00:00Z"),
          },
        ],
      }),
    ])

    const [state] = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1"],
      at: NOW,
    })

    expect(state).toEqual({
      paused: false,
      reason: null,
      resumeAt: null,
      source: { level: "channel_default", id: OTHER_INBOX_ID },
    })
  })

  test("a schedule that no longer exists behaves as no schedule", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({
        workingHoursId: "wh-deleted",
        scheduleDirection: "pause_during_hours",
      }),
    )
    mocks.listWorkingHours.mockResolvedValue([])
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1" }),
    ])

    const [state] = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1"],
      at: NOW,
    })

    expect(state?.paused).toBe(false)
    expect(state?.reason).toBeNull()
  })
})

describe("kill switch — read, enable, disable and audit", () => {
  test("defaults to off for a workspace with no settings row", async () => {
    expect(await aiPauseService.getKillSwitch(WORKSPACE_ID)).toEqual({
      enabled: false,
      enabledAt: null,
      enabledByUserId: null,
      reason: null,
    })
  })

  test("enabling stamps the actor, the instant and the reason, then audits", async () => {
    mocks.setKillSwitch.mockResolvedValue(undefined)
    mocks.findWorkspaceSettings
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        settingsRow({
          killSwitchEnabled: true,
          killSwitchEnabledAt: NOW,
          killSwitchEnabledByUserId: "user-1",
          killSwitchReason: "maintenance",
        }),
      )

    const result = await aiPauseService.enableKillSwitch({
      workspaceId: WORKSPACE_ID,
      enabledByUserId: "user-1",
      reason: "  maintenance  ",
      at: NOW,
    })

    expect(mocks.setKillSwitch).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      enabled: true,
      enabledAt: NOW,
      enabledByUserId: "user-1",
      reason: "maintenance",
    })
    expect(result).toEqual({
      enabled: true,
      enabledAt: NOW,
      enabledByUserId: "user-1",
      reason: "maintenance",
    })
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      action: "update",
      detail: "enabled the AI pause kill switch: maintenance",
    })
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `ai-pause-settings:${WORKSPACE_ID}`,
    ])
  })

  test("enabling an already-enabled switch writes nothing and audits nothing", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ killSwitchEnabled: true, killSwitchReason: "already on" }),
    )

    const result = await aiPauseService.enableKillSwitch({
      workspaceId: WORKSPACE_ID,
      enabledByUserId: "user-2",
      at: NOW,
    })

    expect(mocks.setKillSwitch).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
    expect(result.reason).toBe("already on")
  })

  test("disabling clears the actor and audits", async () => {
    mocks.findWorkspaceSettings
      .mockResolvedValueOnce(settingsRow({ killSwitchEnabled: true }))
      .mockResolvedValueOnce(settingsRow({ killSwitchEnabled: false }))

    await aiPauseService.disableKillSwitch({ workspaceId: WORKSPACE_ID })

    expect(mocks.setKillSwitch).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      enabled: false,
    })
    expect(mocks.dispatchAuditRecord).toHaveBeenCalledWith({
      action: "update",
      detail: "disabled the AI pause kill switch",
    })
  })

  test("disabling an already-off switch is a no-op", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(null)

    await aiPauseService.disableKillSwitch({ workspaceId: WORKSPACE_ID })

    expect(mocks.setKillSwitch).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("the resolver reports the switch once it is on", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ killSwitchEnabled: true }),
    )
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1" }),
    ])

    const [state] = await aiPauseService.resolveMany({
      workspaceId: WORKSPACE_ID,
      conversationIds: ["conv-1"],
      at: NOW,
    })

    expect(state).toEqual({
      paused: true,
      reason: "kill_switch",
      resumeAt: null,
      source: { level: "kill_switch", id: "aps-ws" },
    })
  })
})

describe("saveWorkspaceSettings", () => {
  const input = {
    workspaceId: WORKSPACE_ID,
    staffReplyAutoPauseEnabled: false,
    staffReplyAutoPauseMinutes: 45,
    workingHoursId: null,
    scheduleDirection: "pause_outside_hours" as const,
    defaultMode: "paused" as const,
  }

  test("writes every column, invalidates the tag and audits the field diff", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ staffReplyAutoPauseMinutes: 30 }),
    )
    mocks.upsertWorkspace.mockResolvedValue(
      settingsRow({
        staffReplyAutoPauseEnabled: false,
        staffReplyAutoPauseMinutes: 45,
        scheduleDirection: "pause_outside_hours",
        defaultMode: "paused",
      }),
    )

    const settings = await aiPauseService.saveWorkspaceSettings(input)

    expect(mocks.upsertWorkspace).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      staffReplyAutoPauseEnabled: false,
      staffReplyAutoPauseMinutes: 45,
      workingHoursId: null,
      scheduleDirection: "pause_outside_hours",
      defaultMode: "paused",
    })
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `ai-pause-settings:${WORKSPACE_ID}`,
    ])
    expect(settings.defaultMode).toBe("paused")

    const [{ detail }] = mocks.dispatchAuditRecord.mock.calls[0] as [
      { detail: string },
    ]
    expect(detail).toContain("updated AI pause workspace settings")
    expect(detail).toContain('defaultMode: null -> "paused"')
    expect(detail).toContain("staffReplyAutoPauseMinutes: 30 -> 45")
    // A column the write did not change is absent from the diff.
    expect(detail).not.toContain("workingHoursId")
  })

  test("a schedule of another workspace is not found and nothing is written", async () => {
    mocks.findWorkingHoursById.mockRejectedValue(
      new Error("Working hours not found"),
    )

    await expect(
      aiPauseService.saveWorkspaceSettings({
        ...input,
        workingHoursId: "wh-foreign",
      }),
    ).rejects.toThrowError(WORKING_HOURS_NOT_FOUND)

    expect(mocks.upsertWorkspace).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("an out-of-range minute count is a validation error", async () => {
    await expect(
      aiPauseService.saveWorkspaceSettings({
        ...input,
        staffReplyAutoPauseMinutes: 86_401,
      }),
    ).rejects.toThrowError(MINUTES_RANGE)
    expect(mocks.upsertWorkspace).not.toHaveBeenCalled()
  })

  test("saving settings never touches the kill switch", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(settingsRow())
    mocks.upsertWorkspace.mockResolvedValue(settingsRow(input))

    await aiPauseService.saveWorkspaceSettings(input)

    expect(mocks.setKillSwitch).not.toHaveBeenCalled()
  })

  test("saving unchanged settings is not audited as an update", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(settingsRow(input))
    mocks.upsertWorkspace.mockResolvedValue(settingsRow(input))

    await aiPauseService.saveWorkspaceSettings(input)

    expect(mocks.upsertWorkspace).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("a row holding only kill switch state is not reported as configured", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ killSwitchEnabled: true }),
    )

    const result = await aiPauseService.getWorkspaceSettings(WORKSPACE_ID)

    expect(result.isConfigured).toBe(false)
  })

  test("one non-null setting is enough to report the workspace configured", async () => {
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ defaultMode: "paused" }),
    )

    const result = await aiPauseService.getWorkspaceSettings(WORKSPACE_ID)

    expect(result.isConfigured).toBe(true)
  })
})

describe("channel settings", () => {
  test("a channel with no row reports inherited effective settings", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID })
    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ defaultMode: "paused", staffReplyAutoPauseMinutes: 60 }),
    )

    const result = await aiPauseService.getChannelSettings({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
    })

    expect(result.source).toBe("inherited")
    expect(result.settings.defaultMode).toBe("paused")
    expect(result.settings.staffReplyAutoPauseMinutes).toBe(60)
    expect(result.overrides).toEqual({
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    })
  })

  test("a foreign inbox is not found", async () => {
    mocks.findInbox.mockResolvedValue(undefined)

    await expect(
      aiPauseService.getChannelSettings({
        workspaceId: WORKSPACE_ID,
        inboxId: "inbox-foreign",
      }),
    ).rejects.toThrowError(INBOX_NOT_FOUND)
  })

  test("an omitted field keeps its stored value; an explicit null clears it", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID })
    mocks.findChannelSettings.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
        staffReplyAutoPauseMinutes: 15,
        workingHoursId: "wh-1",
      }),
    )
    mocks.upsertChannel.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
        staffReplyAutoPauseMinutes: 15,
      }),
    )

    await aiPauseService.saveChannelSettings({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      workingHoursId: null,
    })

    expect(mocks.upsertChannel).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      workingHoursId: null,
    })
    const [{ detail }] = mocks.dispatchAuditRecord.mock.calls[0] as [
      { detail: string },
    ]
    expect(detail).toContain('workingHoursId: "wh-1" -> null')
  })

  test("writing the value a field already has is not audited as a change", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID })
    mocks.findChannelSettings.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
      }),
    )

    mocks.upsertChannel.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
      }),
    )

    await aiPauseService.saveChannelSettings({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      defaultMode: "paused",
    })

    expect(mocks.upsertChannel).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
      defaultMode: "paused",
    })
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })

  test("clearing every override audits the reset and invalidates", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID })
    mocks.findChannelSettings.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
        staffReplyAutoPauseMinutes: 15,
      }),
    )
    mocks.clearChannelOverrides.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        staffReplyAutoPauseEnabled: null,
        staffReplyAutoPauseMinutes: null,
        workingHoursId: null,
        scheduleDirection: null,
        defaultMode: null,
      }),
    )

    const result = await aiPauseService.clearChannelSettings({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
    })

    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      `ai-pause-settings:${WORKSPACE_ID}`,
    ])
    expect(mocks.dispatchAuditRecord).toHaveBeenCalled()
    expect(result.source).toBe("inherited")
  })

  test("clearing overrides of a channel that has no row writes nothing", async () => {
    mocks.findInbox.mockResolvedValue({ id: INBOX_ID })
    mocks.findChannelSettings.mockResolvedValue(
      settingsRow({
        id: "aps-inbox-1",
        inboxId: INBOX_ID,
        defaultMode: "paused",
        staffReplyAutoPauseMinutes: 15,
      }),
    )
    mocks.clearChannelOverrides.mockResolvedValue(null)

    await aiPauseService.clearChannelSettings({
      workspaceId: WORKSPACE_ID,
      inboxId: INBOX_ID,
    })

    expect(mocks.invalidateCacheByTags).not.toHaveBeenCalled()
    expect(mocks.dispatchAuditRecord).not.toHaveBeenCalled()
  })
})

describe("conversation state", () => {
  test("a foreign conversation is not found", async () => {
    await expect(
      aiPauseService.getConversationState({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-foreign",
      }),
    ).rejects.toThrowError(CONVERSATION_NOT_FOUND)
  })

  test("an indefinite pause carries no resume instant", async () => {
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1", aiPauseMode: "indefinite" }),
    ])

    const state = await aiPauseService.getConversationState({
      workspaceId: WORKSPACE_ID,
      conversationId: "conv-1",
      at: NOW,
    })

    expect(state.paused).toBe(true)
    expect(state.resumeAt).toBeNull()
    expect(state.mode).toBe("indefinite")
  })

  test("a timed pause without an end instant is refused", async () => {
    await expect(
      aiPauseService.setConversationPause({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-1",
        mode: "timed",
      }),
    ).rejects.toThrowError(TIMED_PAUSE_NEEDS_END)
    expect(mocks.setPause).not.toHaveBeenCalled()
  })

  test("pausing a conversation that does not exist is not found", async () => {
    mocks.setPause.mockResolvedValue(null)

    await expect(
      aiPauseService.setConversationPause({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-foreign",
        mode: "indefinite",
      }),
    ).rejects.toThrowError(CONVERSATION_NOT_FOUND)
  })

  test("resuming writes running_override, skips the pending drafts, and enqueues replyIfUnreplied", async () => {
    mocks.setPause.mockResolvedValue({ id: "conv-1" })
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1", aiPauseMode: "running_override" }),
    ])
    mocks.queueAdd.mockResolvedValue(undefined)

    await aiPauseService.resumeConversation({
      workspaceId: WORKSPACE_ID,
      conversationId: "conv-1",
      pausedByUserId: "user-1",
      at: NOW,
    })

    expect(mocks.setPause).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-1",
        mode: "running_override",
        pausedUntil: null,
        pausedByUserId: "user-1",
      }),
    )
    expect(mocks.markDraftPendingSkipped).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      conversationId: "conv-1",
      skipReason: "ai_resumed",
      resolvedAt: NOW,
    })
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      "replyIfUnreplied",
      {
        type: "replyIfUnreplied",
        data: { workspaceId: WORKSPACE_ID, conversationId: "conv-1" },
      },
      {
        jobId: "reply-if-unreplied-conv-1",
        removeOnComplete: true,
        removeOnFail: true,
      },
    )
  })

  test("resuming skips replyIfUnreplied when caller opts out or kill switch keeps AI paused", async () => {
    mocks.setPause.mockResolvedValue({ id: "conv-1" })
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1", aiPauseMode: "running_override" }),
    ])

    await aiPauseService.resumeConversation({
      workspaceId: WORKSPACE_ID,
      conversationId: "conv-1",
      pausedByUserId: "user-1",
      at: NOW,
      skipReplyIfUnreplied: true,
    })
    expect(mocks.queueAdd).not.toHaveBeenCalled()

    mocks.findWorkspaceSettings.mockResolvedValue(
      settingsRow({ killSwitchEnabled: true }),
    )
    await aiPauseService.resumeConversation({
      workspaceId: WORKSPACE_ID,
      conversationId: "conv-1",
      pausedByUserId: "user-1",
      at: NOW,
    })
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("resuming still succeeds when enqueueing replyIfUnreplied fails", async () => {
    mocks.setPause.mockResolvedValue({ id: "conv-1" })
    mocks.findConversationsByIds.mockResolvedValue([
      conversationRow({ id: "conv-1", aiPauseMode: "running_override" }),
    ])
    mocks.queueAdd.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      aiPauseService.resumeConversation({
        workspaceId: WORKSPACE_ID,
        conversationId: "conv-1",
        pausedByUserId: "user-1",
        at: NOW,
      }),
    ).resolves.toMatchObject({ paused: false })
  })
})
