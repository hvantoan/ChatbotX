import { and, type DatabaseClient, db, eq, isNull, sql } from "../../client"
import { aiPauseSettingsModel } from "../../schema"
import type { AiPauseSettingsModel } from "../../types"

/**
 * The setting columns a channel row may inherit. `NULL` on a channel row means
 * "use the workspace value"; `NULL` on the workspace row means "use
 * `AI_PAUSE_DEFAULTS`" (`partials/ai-pause.ts`). Callers pass `null` explicitly
 * to reset a channel field to inherited.
 */
export type AiPauseSettingValues = Pick<
  typeof aiPauseSettingsModel.$inferInsert,
  | "staffReplyAutoPauseEnabled"
  | "staffReplyAutoPauseMinutes"
  | "workingHoursId"
  | "scheduleDirection"
  | "defaultMode"
>

export type UpsertAiPauseSettingsInput = {
  workspaceId: string
} & AiPauseSettingValues

export type UpsertChannelAiPauseSettingsInput = UpsertAiPauseSettingsInput & {
  inboxId: string
}

export type SetAiKillSwitchInput = {
  workspaceId: string
  enabled: boolean
  /** Instant the switch was flipped; defaults to now when enabling. */
  enabledAt?: Date | null
  enabledByUserId?: string | null
  reason?: string | null
}

const workspaceRowWhere = (workspaceId: string) =>
  and(
    eq(aiPauseSettingsModel.workspaceId, workspaceId),
    isNull(aiPauseSettingsModel.inboxId),
  )

const channelRowWhere = (workspaceId: string, inboxId: string) =>
  and(
    eq(aiPauseSettingsModel.workspaceId, workspaceId),
    eq(aiPauseSettingsModel.inboxId, inboxId),
  )

/**
 * The settings that drive whether a workspace's AI agents pause. Every read and
 * write is scoped by `workspaceId`. Which of the two rows wins is the resolver's
 * job (CB-69), not this repository's: it returns exactly what was stored.
 */
export const aiPauseSettingsRepository = {
  /** The workspace row (`inboxId IS NULL`), or `null` when nobody configured one. */
  async findWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel | null> {
    const [row] = await tx
      .select()
      .from(aiPauseSettingsModel)
      .where(workspaceRowWhere(workspaceId))
      .limit(1)
    return row ?? null
  },

  /** One channel's override row, or `null` when it inherits everything. */
  async findChannel(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel | null> {
    const [row] = await tx
      .select()
      .from(aiPauseSettingsModel)
      .where(channelRowWhere(input.workspaceId, input.inboxId))
      .limit(1)
    return row ?? null
  },

  /** Every channel override of the workspace (the workspace row excluded). */
  async listChannels(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel[]> {
    return await tx
      .select()
      .from(aiPauseSettingsModel)
      .where(
        and(
          eq(aiPauseSettingsModel.workspaceId, workspaceId),
          sql`${aiPauseSettingsModel.inboxId} IS NOT NULL`,
        ),
      )
      .orderBy(aiPauseSettingsModel.inboxId)
  },

  /**
   * Create-or-replace the workspace row. Every setting column is written
   * explicitly (none has a database default); the kill switch belongs to
   * `setKillSwitch` and is left alone on conflict, so saving the settings never
   * flips the switch.
   */
  async upsertWorkspace(
    input: UpsertAiPauseSettingsInput,
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel> {
    const { workspaceId, ...settings } = input
    const [row] = await tx
      .insert(aiPauseSettingsModel)
      .values({ workspaceId, inboxId: null, ...settings })
      .onConflictDoUpdate({
        target: aiPauseSettingsModel.workspaceId,
        targetWhere: isNull(aiPauseSettingsModel.inboxId),
        set: settings,
      })
      .returning()

    if (!row) {
      throw new Error("Failed to upsert AI pause settings")
    }
    return row
  },

  /**
   * Create-or-replace one channel's overrides. The caller sends `null` for a
   * field that must inherit again (see `clearChannelOverrides` for the bulk
   * form); nothing here falls back to a workspace value on its own.
   */
  async upsertChannel(
    input: UpsertChannelAiPauseSettingsInput,
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel> {
    const { workspaceId, inboxId, ...settings } = input
    const [row] = await tx
      .insert(aiPauseSettingsModel)
      .values({ workspaceId, inboxId, ...settings })
      .onConflictDoUpdate({
        target: [
          aiPauseSettingsModel.workspaceId,
          aiPauseSettingsModel.inboxId,
        ],
        targetWhere: sql`${aiPauseSettingsModel.inboxId} IS NOT NULL`,
        set: settings,
      })
      .returning()

    if (!row) {
      throw new Error("Failed to upsert channel AI pause settings")
    }
    return row
  },

  /**
   * Resets every setting of a channel row to inherited (`NULL`). A channel
   * without a row already inherits everything, so a missing row is a no-op
   * rather than an error.
   */
  async clearChannelOverrides(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel | null> {
    const [row] = await tx
      .update(aiPauseSettingsModel)
      .set({
        staffReplyAutoPauseEnabled: null,
        staffReplyAutoPauseMinutes: null,
        workingHoursId: null,
        scheduleDirection: null,
        defaultMode: null,
      })
      .where(channelRowWhere(input.workspaceId, input.inboxId))
      .returning()
    return row ?? null
  },

  /**
   * Flips the workspace kill switch, creating the workspace row when nobody
   * configured the settings yet — a workspace-wide stop must not need settings
   * first. Enabling stamps `enabledAt` (default now) and the actor; disabling
   * clears all three so a later enable cannot show a stale actor or reason.
   * Channel rows are never touched.
   */
  async setKillSwitch(
    input: SetAiKillSwitchInput,
    tx: DatabaseClient = db,
  ): Promise<AiPauseSettingsModel> {
    const killSwitch = input.enabled
      ? {
          killSwitchEnabled: true,
          killSwitchEnabledAt: input.enabledAt ?? new Date(),
          killSwitchEnabledByUserId: input.enabledByUserId ?? null,
          killSwitchReason: input.reason ?? null,
        }
      : {
          killSwitchEnabled: false,
          killSwitchEnabledAt: null,
          killSwitchEnabledByUserId: null,
          killSwitchReason: null,
        }
    const [row] = await tx
      .insert(aiPauseSettingsModel)
      .values({
        workspaceId: input.workspaceId,
        inboxId: null,
        staffReplyAutoPauseEnabled: null,
        staffReplyAutoPauseMinutes: null,
        workingHoursId: null,
        scheduleDirection: null,
        defaultMode: null,
        ...killSwitch,
      })
      .onConflictDoUpdate({
        target: aiPauseSettingsModel.workspaceId,
        targetWhere: isNull(aiPauseSettingsModel.inboxId),
        set: killSwitch,
      })
      .returning()

    if (!row) {
      throw new Error("Failed to set the AI kill switch")
    }
    return row
  },
}
