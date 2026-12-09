import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  type AiPauseDecisionInput,
  computeStaffReplyPauseUntil,
  resolveAiPause,
  resolveConversationPause,
  resolveEffectiveSettings,
  resolvePauseUntil,
  resolveStaffReplyPause,
} from "../src/ai-pause/policy"
import type { AiPauseScheduleDecision } from "../src/ai-pause/schedule"

const NOW = new Date("2026-10-05T09:00:00Z")
const LATER = new Date("2026-10-05T17:00:00Z")

const decision = (
  overrides: Partial<AiPauseDecisionInput> = {},
): AiPauseDecisionInput => ({
  conversationId: "conv-1",
  workspaceSettingsId: "aps-ws",
  channelId: null,
  channelDefaultMode: null,
  workspaceDefaultMode: "running",
  killSwitchEnabled: false,
  schedule: null,
  conversation: null,
  ...overrides,
})

const pausingSchedule = (
  overrides: Partial<AiPauseScheduleDecision & { workingHoursId: string }> = {},
): AiPauseScheduleDecision & { workingHoursId: string } => ({
  pausing: true,
  resumeAt: LATER,
  workingHoursId: "wh-1",
  ...overrides,
})

describe("resolveAiPause — priority matrix", () => {
  type Row = {
    name: string
    input: Partial<AiPauseDecisionInput>
    expected: {
      paused: boolean
      reason: ReturnType<typeof resolveAiPause>["reason"]
      resumeAt: Date | null
      source: ReturnType<typeof resolveAiPause>["source"]
    }
  }

  const rows: Row[] = [
    {
      name: "nothing configured: the AI runs, decided by the workspace default",
      input: {},
      expected: {
        paused: false,
        reason: null,
        resumeAt: null,
        source: { level: "workspace_default", id: "aps-ws" },
      },
    },
    {
      name: "kill switch alone",
      input: { killSwitchEnabled: true },
      expected: {
        paused: true,
        reason: "kill_switch",
        resumeAt: null,
        source: { level: "kill_switch", id: "aps-ws" },
      },
    },
    {
      name: "kill switch beats a pausing schedule",
      input: { killSwitchEnabled: true, schedule: pausingSchedule() },
      expected: {
        paused: true,
        reason: "kill_switch",
        resumeAt: null,
        source: { level: "kill_switch", id: "aps-ws" },
      },
    },
    {
      name: "kill switch beats a running_override",
      input: {
        killSwitchEnabled: true,
        conversation: { kind: "override" },
      },
      expected: {
        paused: true,
        reason: "kill_switch",
        resumeAt: null,
        source: { level: "kill_switch", id: "aps-ws" },
      },
    },
    {
      name: "schedule pauses inside its window and reports the window end",
      input: { schedule: pausingSchedule() },
      expected: {
        paused: true,
        reason: "schedule",
        resumeAt: LATER,
        source: { level: "schedule", id: "wh-1" },
      },
    },
    {
      name: "schedule beats a paused channel default",
      input: { schedule: pausingSchedule(), channelDefaultMode: "paused" },
      expected: {
        paused: true,
        reason: "schedule",
        resumeAt: LATER,
        source: { level: "schedule", id: "wh-1" },
      },
    },
    {
      name: "schedule beats a running_override (it only ever pauses)",
      input: {
        schedule: pausingSchedule(),
        conversation: { kind: "override" },
      },
      expected: {
        paused: true,
        reason: "schedule",
        resumeAt: LATER,
        source: { level: "schedule", id: "wh-1" },
      },
    },
    {
      name: "a non-pausing schedule falls through to the conversation state",
      input: {
        schedule: { pausing: false, resumeAt: null, workingHoursId: "wh-1" },
        conversation: { kind: "pausing", resumeAt: LATER },
      },
      expected: {
        paused: true,
        reason: "conversation",
        resumeAt: LATER,
        source: { level: "conversation", id: "conv-1" },
      },
    },
    {
      name: "an indefinite conversation pause has no end",
      input: { conversation: { kind: "pausing", resumeAt: null } },
      expected: {
        paused: true,
        reason: "conversation",
        resumeAt: null,
        source: { level: "conversation", id: "conv-1" },
      },
    },
    {
      name: "a paused channel row default pauses indefinitely",
      input: { channelId: "inbox-1", channelDefaultMode: "paused" },
      expected: {
        paused: true,
        reason: "channel_default",
        resumeAt: null,
        source: { level: "channel_default", id: "inbox-1" },
      },
    },
    {
      name: "a paused workspace row pauses when the channel inherits",
      input: { channelDefaultMode: null, workspaceDefaultMode: "paused" },
      expected: {
        paused: true,
        reason: "workspace_default",
        resumeAt: null,
        source: { level: "workspace_default", id: "aps-ws" },
      },
    },
    {
      name: "channel running beats a paused workspace default",
      input: {
        channelId: "inbox-1",
        channelDefaultMode: "running",
        workspaceDefaultMode: "paused",
      },
      expected: {
        paused: false,
        reason: null,
        resumeAt: null,
        source: { level: "channel_default", id: "inbox-1" },
      },
    },
    {
      name: "running_override lets the AI run over a paused channel default",
      input: {
        channelId: "inbox-1",
        channelDefaultMode: "paused",
        conversation: { kind: "override" },
      },
      expected: {
        paused: false,
        reason: null,
        resumeAt: null,
        source: { level: "conversation", id: "conv-1" },
      },
    },
    {
      name: "running_override lets the AI run over a paused workspace default",
      input: {
        workspaceDefaultMode: "paused",
        conversation: { kind: "override" },
      },
      expected: {
        paused: false,
        reason: null,
        resumeAt: null,
        source: { level: "conversation", id: "conv-1" },
      },
    },
  ]

  for (const row of rows) {
    test(row.name, () => {
      expect(resolveAiPause(decision(row.input))).toEqual(row.expected)
    })
  }

  test("an expired timed pause is no state at all and falls through", () => {
    const conversation = resolveConversationPause(
      { mode: "timed", pausedUntil: new Date("2026-10-05T08:59:00Z") },
      NOW,
    )
    expect(conversation).toBeNull()
    expect(
      resolveAiPause(
        decision({
          conversation,
          channelDefaultMode: "paused",
          channelId: "i",
        }),
      ),
    ).toEqual({
      paused: true,
      reason: "channel_default",
      resumeAt: null,
      source: { level: "channel_default", id: "i" },
    })
  })
})

describe("resolveConversationPause", () => {
  test("no mode and running_override are not pauses", () => {
    expect(
      resolveConversationPause({ mode: null, pausedUntil: null }, NOW),
    ).toBe(null)
    expect(
      resolveConversationPause(
        { mode: "running_override", pausedUntil: null },
        NOW,
      ),
    ).toEqual({ kind: "override" })
  })

  test("indefinite pauses with no end", () => {
    expect(
      resolveConversationPause({ mode: "indefinite", pausedUntil: null }, NOW),
    ).toEqual({ kind: "pausing", resumeAt: null })
  })

  test("a timed pause is active strictly before its instant", () => {
    expect(
      resolveConversationPause({ mode: "timed", pausedUntil: LATER }, NOW),
    ).toEqual({ kind: "pausing", resumeAt: LATER })
    expect(
      resolveConversationPause({ mode: "timed", pausedUntil: NOW }, NOW),
    ).toBeNull()
  })

  test("staff_reply behaves like timed", () => {
    expect(
      resolveConversationPause(
        { mode: "staff_reply", pausedUntil: LATER },
        NOW,
      ),
    ).toEqual({ kind: "pausing", resumeAt: LATER })
    expect(
      resolveConversationPause(
        { mode: "staff_reply", pausedUntil: new Date("2026-10-05T08:00:00Z") },
        NOW,
      ),
    ).toBeNull()
  })

  test("a timed mode written without an instant never pauses forever", () => {
    expect(
      resolveConversationPause({ mode: "timed", pausedUntil: null }, NOW),
    ).toBeNull()
    expect(
      resolveConversationPause({ mode: "staff_reply", pausedUntil: null }, NOW),
    ).toBeNull()
  })
})

describe("computeStaffReplyPauseUntil", () => {
  test("adds the configured minutes to the staff reply instant", () => {
    expect(
      computeStaffReplyPauseUntil({ from: NOW, minutes: 30 })?.toISOString(),
    ).toBe("2026-10-05T09:30:00.000Z")
  })

  test("clamps to AI_PAUSE_MAX_MINUTES", () => {
    expect(
      computeStaffReplyPauseUntil({
        from: NOW,
        minutes: AI_PAUSE_MAX_MINUTES * 10,
      })?.toISOString(),
    ).toBe(
      new Date(NOW.getTime() + AI_PAUSE_MAX_MINUTES * 60_000).toISOString(),
    )
  })

  test("zero or negative minutes mean 'until a human resumes' (no instant)", () => {
    expect(computeStaffReplyPauseUntil({ from: NOW, minutes: 0 })).toBeNull()
    expect(computeStaffReplyPauseUntil({ from: NOW, minutes: -5 })).toBeNull()
    expect(
      computeStaffReplyPauseUntil({ from: NOW, minutes: Number.NaN }),
    ).toBeNull()
  })
})

describe("resolveStaffReplyPause", () => {
  test("disabled auto-pause writes nothing", () => {
    expect(
      resolveStaffReplyPause({ enabled: false, minutes: 30, from: NOW }),
    ).toBeNull()
  })

  test("a positive duration is a timed staff_reply pause", () => {
    expect(
      resolveStaffReplyPause({ enabled: true, minutes: 30, from: NOW }),
    ).toEqual({
      mode: "staff_reply",
      pausedUntil: new Date("2026-10-05T09:30:00Z"),
    })
  })

  test("zero minutes becomes an indefinite pause the repository accepts", () => {
    expect(
      resolveStaffReplyPause({ enabled: true, minutes: 0, from: NOW }),
    ).toEqual({ mode: "indefinite", pausedUntil: null })
  })
})

describe("resolvePauseUntil", () => {
  test("clamps a duration into 1..AI_PAUSE_MAX_MINUTES", () => {
    expect(
      resolvePauseUntil({ from: NOW, durationMinutes: 0 }).toISOString(),
    ).toBe("2026-10-05T09:01:00.000Z")
    expect(
      resolvePauseUntil({
        from: NOW,
        durationMinutes: AI_PAUSE_MAX_MINUTES + 1,
      }).toISOString(),
    ).toBe(
      new Date(NOW.getTime() + AI_PAUSE_MAX_MINUTES * 60_000).toISOString(),
    )
  })
})

describe("resolveEffectiveSettings", () => {
  test("no rows at all: the code defaults", () => {
    const { settings, channelOverrides } = resolveEffectiveSettings({
      workspace: null,
      channel: null,
    })
    expect(settings).toEqual({
      staffReplyAutoPauseEnabled: true,
      staffReplyAutoPauseMinutes: 30,
      workingHoursId: null,
      scheduleDirection: "pause_during_hours",
      defaultMode: "running",
    })
    expect(channelOverrides).toEqual({
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    })
  })

  test("each channel column inherits on its own, not as a block", () => {
    const { settings, channelOverrides } = resolveEffectiveSettings({
      workspace: {
        staffReplyAutoPauseEnabled: false,
        staffReplyAutoPauseMinutes: 90,
        workingHoursId: "wh-ws",
        scheduleDirection: "pause_outside_hours",
        defaultMode: "paused",
      },
      channel: {
        staffReplyAutoPauseEnabled: null,
        staffReplyAutoPauseMinutes: 15,
        workingHoursId: null,
        scheduleDirection: "pause_during_hours",
        defaultMode: null,
      },
    })
    expect(settings).toEqual({
      staffReplyAutoPauseEnabled: false,
      staffReplyAutoPauseMinutes: 15,
      workingHoursId: "wh-ws",
      scheduleDirection: "pause_during_hours",
      defaultMode: "paused",
    })
    expect(channelOverrides).toEqual({
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: 15,
      workingHoursId: null,
      scheduleDirection: "pause_during_hours",
      defaultMode: null,
    })
  })
})
