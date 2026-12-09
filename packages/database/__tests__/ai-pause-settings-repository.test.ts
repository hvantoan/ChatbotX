import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { aiPauseSettingsRepository } from "../src/repositories/ai-pause-settings/repository"
import { aiPauseSettingsModel } from "../src/schema"

const dialect = new PgDialect()
const AT_LEAST_ONE_SETTING = /at least one setting/
const SETTINGS = {
  staffReplyAutoPauseEnabled: true,
  staffReplyAutoPauseMinutes: 30,
  workingHoursId: "wh-1",
  scheduleDirection: "pause_during_hours" as const,
  defaultMode: "running" as const,
}

const buildUpsertTx = (returned: unknown[]) => {
  const returning = vi.fn().mockResolvedValue(returned)
  const onConflictDoUpdate = vi.fn().mockReturnValue({ returning })
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate })
  const insert = vi.fn().mockReturnValue({ values })
  return {
    tx: { insert } as unknown as DatabaseClient,
    insert,
    values,
    onConflictDoUpdate,
  }
}

const buildUpdateTx = (returned: unknown[]) => {
  const returning = vi.fn().mockResolvedValue(returned)
  const where = vi.fn().mockReturnValue({ returning })
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  return {
    tx: { update } as unknown as DatabaseClient,
    set,
  }
}

/** The conflict predicate as SQL text, unqualified by the table name. */
const conflictWhere = (config: { targetWhere?: unknown }): string | null =>
  config.targetWhere
    ? dialect
        .sqlToQuery(
          config.targetWhere as Parameters<typeof dialect.sqlToQuery>[0],
        )
        .sql.replaceAll('"AIPauseSettings".', "")
        .replaceAll("(", "")
        .replaceAll(")", "")
        .replaceAll("is not null", "IS NOT NULL")
        .replaceAll("is null", "IS NULL")
    : null

describe("aiPauseSettingsRepository.upsertWorkspace", () => {
  test("writes the settings and conflicts on the workspace row without touching the kill switch", async () => {
    const row = { id: "aps-1", workspaceId: "ws-1", ...SETTINGS }
    const { tx, values, onConflictDoUpdate } = buildUpsertTx([row])

    await expect(
      aiPauseSettingsRepository.upsertWorkspace(
        { workspaceId: "ws-1", ...SETTINGS },
        tx,
      ),
    ).resolves.toBe(row)

    expect(values).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: null,
      ...SETTINGS,
    })
    const config = onConflictDoUpdate.mock.calls[0]?.[0] as {
      target: unknown
      set: unknown
      targetWhere?: unknown
    }
    // The partial unique index `(workspaceId) WHERE inboxId IS NULL`.
    expect(config.target).toBe(aiPauseSettingsModel.workspaceId)
    expect(conflictWhere(config)).toBe('"inboxId" IS NULL')
    // Saving the settings never flips a workspace-wide stop.
    expect(config.set).toEqual(SETTINGS)
  })
})

describe("aiPauseSettingsRepository.upsertChannel", () => {
  test("stores every omitted channel field as NULL, which means inherit", async () => {
    const inherit = {
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    }
    const row = { id: "aps-2", workspaceId: "ws-1", inboxId: "inbox-1" }
    const { tx, values, onConflictDoUpdate } = buildUpsertTx([row])

    await aiPauseSettingsRepository.upsertChannel(
      { workspaceId: "ws-1", inboxId: "inbox-1", ...inherit },
      tx,
    )

    // Inherit is written explicitly: nothing falls back at insert time.
    expect(values).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      ...inherit,
    })
    const config = onConflictDoUpdate.mock.calls[0]?.[0] as {
      target: unknown
      targetWhere?: unknown
      set: unknown
    }
    // The channel partial unique index, so two saves converge on one row.
    expect(config.target).toEqual([
      aiPauseSettingsModel.workspaceId,
      aiPauseSettingsModel.inboxId,
    ])
    expect(conflictWhere(config)).toBe('"inboxId" IS NOT NULL')
    expect(config.set).toEqual(inherit)
  })

  test("a conflict write touches only supplied fields, so a concurrent partial write survives", async () => {
    const { tx, values, onConflictDoUpdate } = buildUpsertTx([{ id: "aps-2" }])

    await aiPauseSettingsRepository.upsertChannel(
      { workspaceId: "ws-1", inboxId: "inbox-1", workingHoursId: null },
      tx,
    )

    // Omitted fields are inherit-on-insert, but absent from the conflict set:
    // one admin clearing the schedule cannot clobber another admin's default.
    expect(values).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    })
    const config = onConflictDoUpdate.mock.calls[0]?.[0] as { set: unknown }
    expect(config.set).toEqual({ workingHoursId: null })
  })

  test("an upsert without one supplied setting is rejected", async () => {
    await expect(
      aiPauseSettingsRepository.upsertChannel({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
      }),
    ).rejects.toThrow(AT_LEAST_ONE_SETTING)
  })

  test("a partial override keeps the fields it does not set at NULL when cleared", async () => {
    const { tx, set } = buildUpdateTx([{ id: "aps-2" }])

    await aiPauseSettingsRepository.clearChannelOverrides(
      { workspaceId: "ws-1", inboxId: "inbox-1" },
      tx,
    )

    expect(set).toHaveBeenCalledWith({
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
    })
  })
})

describe("aiPauseSettingsRepository.setKillSwitch", () => {
  test("enabling stamps the actor, the instant and the reason on the workspace row", async () => {
    const enabledAt = new Date("2026-12-08T09:00:00.000Z")
    const row = { id: "aps-1", killSwitchEnabled: true }
    const { tx, values, onConflictDoUpdate } = buildUpsertTx([row])

    await aiPauseSettingsRepository.setKillSwitch(
      {
        workspaceId: "ws-1",
        enabled: true,
        enabledAt,
        enabledByUserId: "user-1",
        reason: "incident",
      },
      tx,
    )

    // A workspace with no settings row still gets one: a stop cannot wait for
    // a settings screen nobody opened.
    expect(values).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: null,
      staffReplyAutoPauseEnabled: null,
      staffReplyAutoPauseMinutes: null,
      workingHoursId: null,
      scheduleDirection: null,
      defaultMode: null,
      killSwitchEnabled: true,
      killSwitchEnabledAt: enabledAt,
      killSwitchEnabledByUserId: "user-1",
      killSwitchReason: "incident",
    })
    const config = onConflictDoUpdate.mock.calls[0]?.[0] as {
      set: Record<string, unknown>
      targetWhere?: unknown
    }
    expect(config.set).toEqual({
      killSwitchEnabled: true,
      killSwitchEnabledAt: enabledAt,
      killSwitchEnabledByUserId: "user-1",
      killSwitchReason: "incident",
    })
    expect(conflictWhere(config)).toBe('"inboxId" IS NULL')
  })

  test("disabling clears the actor, the instant and the reason", async () => {
    const { tx, onConflictDoUpdate } = buildUpsertTx([{ id: "aps-1" }])

    await aiPauseSettingsRepository.setKillSwitch(
      { workspaceId: "ws-1", enabled: false },
      tx,
    )

    const config = onConflictDoUpdate.mock.calls[0]?.[0] as { set: unknown }
    expect(config.set).toEqual({
      killSwitchEnabled: false,
      killSwitchEnabledAt: null,
      killSwitchEnabledByUserId: null,
      killSwitchReason: null,
    })
  })
})
