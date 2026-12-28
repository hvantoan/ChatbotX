import {
  AI_PAUSE_DEFAULTS,
  AI_PAUSE_MAX_MINUTES,
  type AiPauseDefaultMode,
  type AiPauseMode,
  type AiPauseScheduleDirection,
} from "@inboxos.io/database/partials"
import {
  aiDraftRepository,
  aiPauseSettingsRepository,
  conversationAiPauseRepository,
} from "@inboxos.io/database/repositories"
import type {
  AiPauseSettingsModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { withCache } from "@inboxos.io/redis"
import { AIJobAction, aiAgentQueue } from "@inboxos.io/worker-config"
import { BaseService } from "../base.service"
import { pickMostRecentContactInbox } from "../contact-inbox/service"
import {
  allowsConversationMemberScope,
  type ConversationMemberScope,
} from "../conversation/member-scope-policy"
import { conversationService } from "../conversation/service"
import { notFoundException, validationException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import type {
  WorkingDateOverrides,
  WorkingInterval,
} from "../working-hours/duration"
import { workingHoursService } from "../working-hours/service"
import { resolveWorkingHoursTimezone } from "../working-hours/timezone"
import { workspaceService } from "../workspace/service"
import { aiPauseSettingsCacheTag } from "./cache-tag"
import {
  type AiPauseSettingsValues,
  resolveAiPause,
  resolveConversationPause,
  resolveEffectiveSettings,
  resolveStaffReplyPause,
} from "./policy"
import {
  AI_PAUSE_SCHEDULE_SCAN_DAYS,
  type AiPauseScheduleDecision,
  assertSingleDayIntervals,
  endOfLocalDay,
  evaluateAiPauseSchedule,
  findScheduleBoundary,
} from "./schedule"
import type {
  AiPauseChannelOverrides,
  AiPauseChannelSettings,
  AiPauseConversationResolution,
  AiPauseEffectiveSettings,
  AiPauseKillSwitch,
  AiPauseState,
} from "./types"

/**
 * Bounds how long a stale settings read can outlive a failed tag invalidation.
 * The worker reads the resolver on the inbound hot path, so the settings are
 * cached, but a pause an admin just switched on must reach it within seconds —
 * tag invalidation is the primary path, this TTL is only the backstop.
 *
 * Conversation state is deliberately NOT cached: it lives on the conversation
 * row behind `Conversation_aiPausedUntil_idx` and must reflect a write
 * immediately.
 */
const SETTINGS_CACHE_TTL_SECONDS = 5 * 60

const workspaceSettingsCacheKey = (workspaceId: string) =>
  `ai-pause-settings:${workspaceId}:workspace`

const channelSettingsCacheKey = (workspaceId: string) =>
  `ai-pause-settings:${workspaceId}:channels`

/** Wrapped because `withCache` skips a `null`/`undefined` result. */
type CachedWorkspaceSettings = { settings: AiPauseSettingsModel | null }
type CachedChannelSettings = { channels: AiPauseSettingsModel[] }

/**
 * How many expired pauses the resume job reads per page. Kept small so one run
 * never holds a long transaction or scans the whole partial index.
 */
export const AI_PAUSE_RESUME_BATCH_SIZE = 200

/**
 * Per-run cap on those pages (at most `AI_PAUSE_RESUME_BATCH_SIZE * this` rows
 * settled in one run). The job runs every minute, so a backlog drains over a
 * few runs instead of one unbounded pass.
 */
export const AI_PAUSE_RESUME_MAX_BATCHES = 5

const MS_PER_DAY = 86_400_000

const settingsValues = (row: AiPauseSettingsModel): AiPauseSettingsValues => ({
  staffReplyAutoPauseEnabled: row.staffReplyAutoPauseEnabled,
  staffReplyAutoPauseMinutes: row.staffReplyAutoPauseMinutes,
  workingHoursId: row.workingHoursId,
  scheduleDirection: row.scheduleDirection,
  defaultMode: row.defaultMode,
})

const nulls = (): AiPauseChannelOverrides => ({
  staffReplyAutoPauseEnabled: null,
  staffReplyAutoPauseMinutes: null,
  workingHoursId: null,
  scheduleDirection: null,
  defaultMode: null,
})

/** What a full workspace-settings write stores (nothing is nullable there). */
export type SaveAiPauseWorkspaceSettingsInput = {
  workspaceId: string
  staffReplyAutoPauseEnabled: boolean
  staffReplyAutoPauseMinutes: number
  workingHoursId: string | null
  scheduleDirection: AiPauseScheduleDirection
  defaultMode: AiPauseDefaultMode
}

/**
 * A partial channel write: an omitted field keeps its stored value, an explicit
 * `null` clears that field back to "inherit from the workspace".
 */
export type SaveAiPauseChannelSettingsInput = {
  workspaceId: string
  inboxId: string
  staffReplyAutoPauseEnabled?: boolean | null
  staffReplyAutoPauseMinutes?: number | null
  workingHoursId?: string | null
  scheduleDirection?: AiPauseScheduleDirection | null
  defaultMode?: AiPauseDefaultMode | null
}

export type SetAiPauseConversationInput = {
  workspaceId: string
  conversationId: string
  /** `indefinite`/`running_override` store no end instant; the timed ones need one. */
  mode: AiPauseMode
  pausedUntil?: Date | null
  pausedByUserId?: string | null
  at?: Date
}

/**
 * The conversation columns the resolver reads, plus the contact-inbox relation
 * it resolves the channel through (a Conversation has no inbox column).
 */
type AiPauseConversationRow = Pick<
  ConversationModel,
  | "id"
  | "aiPauseMode"
  | "aiPausedUntil"
  | "aiPausedAt"
  | "aiPausedByUserId"
  | "assignedUserId"
  | "assignedInboxTeamId"
> & { contactInboxes: ContactInboxModel[] }

/** One schedule configuration an inbox's effective settings point at. */
type ResolvedSchedule = {
  workingHoursId: string
  intervals: readonly WorkingInterval[]
  dateOverrides: WorkingDateOverrides | undefined
  timezone: string
}

const assertMinutes = (value: number): void => {
  if (
    !(Number.isInteger(value) && value >= 0 && value <= AI_PAUSE_MAX_MINUTES)
  ) {
    throw validationException(
      "staffReplyAutoPauseMinutes",
      `Minutes must be a whole number between 0 and ${AI_PAUSE_MAX_MINUTES}`,
      { max: AI_PAUSE_MAX_MINUTES },
    )
  }
}

class AiPauseService extends BaseService {
  // ─── Reads (cached) ─────────────────────────────────────────────────────
  private loadWorkspaceSettings(
    workspaceId: string,
  ): Promise<CachedWorkspaceSettings> {
    return withCache(
      workspaceSettingsCacheKey(workspaceId),
      async (): Promise<CachedWorkspaceSettings> => ({
        settings: await aiPauseSettingsRepository.findWorkspace(workspaceId),
      }),
      {
        ttl: SETTINGS_CACHE_TTL_SECONDS,
        tags: [aiPauseSettingsCacheTag(workspaceId)],
      },
    )
  }

  /**
   * Every channel override of the workspace in one cached value. `resolveMany`
   * resolves a page of conversations from this plus the workspace row, so a
   * 30-conversation inbox page costs two settings reads, not 30.
   */
  private loadChannelSettings(
    workspaceId: string,
  ): Promise<CachedChannelSettings> {
    return withCache(
      channelSettingsCacheKey(workspaceId),
      async (): Promise<CachedChannelSettings> => ({
        channels: await aiPauseSettingsRepository.listChannels(workspaceId),
      }),
      {
        ttl: SETTINGS_CACHE_TTL_SECONDS,
        tags: [aiPauseSettingsCacheTag(workspaceId)],
      },
    )
  }

  /** Drops the workspace's cached settings (after any write to them). */
  async invalidate(workspaceId: string): Promise<void> {
    await this.invalidateCacheTags(aiPauseSettingsCacheTag(workspaceId))
  }

  /** Post-commit invalidation: a cache outage must not fail the write. */
  private async invalidateAfterWrite(workspaceId: string): Promise<void> {
    try {
      await this.invalidate(workspaceId)
    } catch (err) {
      logger.warn(
        { err, workspaceId },
        "AI pause settings cache invalidation failed",
      )
    }
  }

  // ─── Resolver (the core deliverable) ────────────────────────────────────
  /**
   * Whether the AI may reply to one conversation right now, and why not.
   * Implemented on top of {@link resolveMany} so the single and bulk answers
   * can never disagree.
   */
  async resolve(input: {
    workspaceId: string
    conversationId: string
    at?: Date
  }): Promise<AiPauseState> {
    const [state] = await this.resolveMany({
      workspaceId: input.workspaceId,
      conversationIds: [input.conversationId],
      at: input.at,
    })
    return (
      state ?? {
        paused: false,
        reason: null,
        resumeAt: null,
        source: null,
      }
    )
  }

  /**
   * The pause state of a page of conversations: at most one workspace-settings
   * read, one channel-settings read, one conversation-state read and one
   * working-hours read, however many ids are asked for. Order matches the
   * input; an id that is not a conversation of the workspace (or is outside
   * the member scope passed by the session API) yields an unpaused state with
   * `source: null` rather than shifting the array.
   */
  async resolveMany(input: {
    workspaceId: string
    conversationIds: string[]
    at?: Date
    /** A signed-in member's conversation scope; omitted means workspace-level (token). */
    accessScope?: ConversationMemberScope
  }): Promise<AiPauseState[]> {
    const { states } = await this.resolveWithRows(input)
    return states
  }

  /**
   * `resolveMany` plus the conversation rows it already loaded, for callers
   * that also need the raw pause columns (get state, set pause). Keeps the read
   * count of the hot path identical to the bulk read.
   */
  private async resolveWithRows(input: {
    workspaceId: string
    conversationIds: string[]
    at?: Date
    accessScope?: ConversationMemberScope
  }): Promise<{
    states: AiPauseState[]
    conversations: Map<string, AiPauseConversationRow>
  }> {
    const { workspaceId } = input
    const at = input.at ?? new Date()
    const uniqueIds = [...new Set(input.conversationIds)]
    if (uniqueIds.length === 0) {
      return { states: [], conversations: new Map() }
    }

    const [workspaceSettings, channelSettings, conversations] =
      await Promise.all([
        this.loadWorkspaceSettings(workspaceId),
        this.loadChannelSettings(workspaceId),
        conversationService.findManyByIds({
          workspaceId,
          ids: uniqueIds,
          with: { contactInboxes: true },
        }),
      ])

    const workspaceRow = workspaceSettings.settings
    const workspaceValues = workspaceRow ? settingsValues(workspaceRow) : null
    const workspaceSettingsId = workspaceRow?.id ?? workspaceId
    // The workspace-level fallback, BEFORE any channel override: the decision
    // reports `workspace_default` exactly when the inbox does not override the
    // default itself, which is what tells an admin where to change it.
    const workspaceDefaultMode =
      workspaceValues?.defaultMode ?? AI_PAUSE_DEFAULTS.defaultMode
    const channelByInboxId = new Map(
      channelSettings.channels.map((row) => [row.inboxId ?? "", row]),
    )
    const conversationById = new Map(
      conversations.map((conversation) => [conversation.id, conversation]),
    )
    // A Conversation carries no inbox column: its thread belongs to the
    // contact's most recently active connection, and the single DM row a
    // contact owns is shared across all of their channels. The relation is
    // loaded with the conversations (one query), so this costs no extra read —
    // and the picker is the same rule `findRecentByContactId` uses.
    const inboxIdFor = (conversationId: string): string => {
      const conversation = conversationById.get(conversationId)
      if (!conversation) {
        return ""
      }
      return (
        pickMostRecentContactInbox(conversation.contactInboxes)?.inboxId ?? ""
      )
    }

    // One effective-settings computation per inbox: every conversation of the
    // same channel inherits exactly the same values.
    const effectiveByInboxId = new Map<
      string,
      ReturnType<typeof resolveEffectiveSettings>
    >()
    const effectiveFor = (inboxId: string) => {
      let effective = effectiveByInboxId.get(inboxId)
      if (!effective) {
        const channelRow = channelByInboxId.get(inboxId) ?? null
        effective = resolveEffectiveSettings({
          workspace: workspaceValues,
          channel: channelRow ? settingsValues(channelRow) : null,
        })
        effectiveByInboxId.set(inboxId, effective)
      }
      return effective
    }

    const schedules = await this.loadSchedules({
      workspaceId,
      at,
      workingHoursIds: [
        ...new Set(
          conversations
            .map((conversation) => effectiveFor(inboxIdFor(conversation.id)))
            .map((effective) => effective.settings.workingHoursId)
            .filter((id): id is string => Boolean(id)),
        ),
      ],
    })

    const scheduleCache = new Map<string, AiPauseScheduleDecision | null>()
    const scheduleFor = (
      workingHoursId: string | null,
      direction: AiPauseScheduleDirection,
    ): (AiPauseScheduleDecision & { workingHoursId: string }) | null => {
      if (!workingHoursId) {
        return null
      }
      const key = `${workingHoursId}:${direction}`
      const cached = scheduleCache.get(key)
      if (cached !== undefined) {
        return cached ? { ...cached, workingHoursId } : null
      }
      const schedule = schedules.get(workingHoursId)
      if (!schedule) {
        // Deleted, or a schedule of another workspace: behaves as "no
        // schedule". Never a cross-workspace lookup.
        scheduleCache.set(key, null)
        return null
      }
      const decision = evaluateAiPauseSchedule({
        at,
        intervals: schedule.intervals,
        timezone: schedule.timezone,
        dateOverrides: schedule.dateOverrides,
        direction,
      })
      scheduleCache.set(key, decision)
      return { ...decision, workingHoursId }
    }

    const stateFor = (conversationId: string): AiPauseState => {
      const conversation = conversationById.get(conversationId)
      if (
        !conversation ||
        (input.accessScope &&
          !allowsConversationMemberScope(input.accessScope, conversation))
      ) {
        return { paused: false, reason: null, resumeAt: null, source: null }
      }
      const inboxId = inboxIdFor(conversationId)
      const effective = effectiveFor(inboxId)
      const channelRow = channelByInboxId.get(inboxId) ?? null
      return resolveAiPause({
        conversationId,
        workspaceSettingsId,
        channelId: channelRow ? inboxId : null,
        channelDefaultMode: channelRow?.defaultMode ?? null,
        workspaceDefaultMode,
        killSwitchEnabled: workspaceRow?.killSwitchEnabled === true,
        schedule: scheduleFor(
          effective.settings.workingHoursId,
          effective.settings.scheduleDirection,
        ),
        conversation: resolveConversationPause(
          {
            mode: conversation.aiPauseMode,
            pausedUntil: conversation.aiPausedUntil,
          },
          at,
        ),
      })
    }

    return {
      states: input.conversationIds.map((conversationId) =>
        stateFor(conversationId),
      ),
      conversations: conversationById,
    }
  }

  /**
   * The schedule configuration behind a set of effective `workingHoursId`s:
   * one cached schedule list, one workspace read for the timezone (only when a
   * schedule is actually configured), one date-override read for all of them.
   */
  private async loadSchedules(input: {
    workspaceId: string
    at: Date
    workingHoursIds: string[]
  }): Promise<Map<string, ResolvedSchedule>> {
    const { workspaceId, at, workingHoursIds } = input
    const schedules = new Map<string, ResolvedSchedule>()
    if (workingHoursIds.length === 0) {
      return schedules
    }
    const [allSchedules, workspace] = await Promise.all([
      workingHoursService.listByWorkspace({ workspaceId }),
      workspaceService.find({ where: { id: workspaceId } }),
    ])
    const timezone = resolveWorkingHoursTimezone(
      workspace ?? { id: workspaceId },
    )
    const overridesBySchedule =
      await workingHoursService.findDateOverridesForSchedules({
        workspaceId,
        workingHoursIds,
        from: at,
        to: new Date(
          at.getTime() + (AI_PAUSE_SCHEDULE_SCAN_DAYS + 1) * MS_PER_DAY,
        ),
      })
    for (const schedule of allSchedules) {
      if (!workingHoursIds.includes(schedule.id)) {
        continue
      }
      schedules.set(schedule.id, {
        workingHoursId: schedule.id,
        intervals: schedule.intervals,
        dateOverrides: overridesBySchedule.get(schedule.id),
        timezone,
      })
    }
    return schedules
  }

  /**
   * When the current open window ends, for a caller that wants "🔒 until the
   * schedule closes" instead of the resolved `resumeAt` (the inbox badge uses
   * the resolved value; this is for a caller that shows the window itself).
   */
  async findScheduleWindowEnd(input: {
    workspaceId: string
    inboxId?: string | null
    at?: Date
  }): Promise<Date | null> {
    const at = input.at ?? new Date()
    const effective = await this.findEffectiveSettings(input)
    if (!effective.workingHoursId) {
      return null
    }
    const schedules = await this.loadSchedules({
      workspaceId: input.workspaceId,
      at,
      workingHoursIds: [effective.workingHoursId],
    })
    const schedule = schedules.get(effective.workingHoursId)
    if (!schedule) {
      return null
    }
    return findScheduleBoundary({
      at,
      intervals: schedule.intervals,
      timezone: schedule.timezone,
      dateOverrides: schedule.dateOverrides,
      want: "closed",
    })
  }

  // ─── Conversation state ────────────────────────────────────────────────
  /** The conversation's resolved pause answer plus the raw columns. */
  async getConversationState(input: {
    workspaceId: string
    conversationId: string
    at?: Date
  }): Promise<AiPauseConversationResolution> {
    const { states, conversations } = await this.resolveWithRows({
      workspaceId: input.workspaceId,
      conversationIds: [input.conversationId],
      at: input.at,
    })
    const state = states[0]
    const conversation = conversations.get(input.conversationId)
    if (!(state && conversation)) {
      throw notFoundException("Conversation not found")
    }
    return {
      ...state,
      conversationId: conversation.id,
      mode: conversation.aiPauseMode,
      pausedUntil: conversation.aiPausedUntil,
      pausedAt: conversation.aiPausedAt,
      pausedByUserId: conversation.aiPausedByUserId,
    }
  }

  /**
   * Writes the conversation's own pause state. The conversation is looked up
   * through the workspace-scoped resolver first, so a foreign id is "not found"
   * instead of a silent no-op.
   */
  async setConversationPause(
    input: SetAiPauseConversationInput,
  ): Promise<AiPauseConversationResolution> {
    const { workspaceId, conversationId, mode } = input
    if ((mode === "timed" || mode === "staff_reply") && !input.pausedUntil) {
      throw validationException(
        "pausedUntil",
        `A ${mode} pause needs the instant it ends`,
      )
    }
    const pausedUntil =
      mode === "timed" || mode === "staff_reply"
        ? (input.pausedUntil ?? null)
        : null
    const state = await conversationAiPauseRepository.setPause({
      workspaceId,
      conversationId,
      mode,
      pausedUntil,
      pausedAt: input.at ?? new Date(),
      pausedByUserId: input.pausedByUserId ?? null,
    })
    if (!state) {
      throw notFoundException("Conversation not found")
    }
    return this.getConversationState({ workspaceId, conversationId })
  }

  /**
   * Tiếp tục chạy AI cho hội thoại (`running_override`), bỏ qua các bản nháp
   * đang chờ với lý do `ai_resumed`, và đẩy job kiểm tra tin nhắn khách chưa
   * trả lời trừ khi caller tự đẩy job hoặc AI vẫn đang bị chặn bởi kill switch/lịch.
   */
  async resumeConversation(input: {
    workspaceId: string
    conversationId: string
    pausedByUserId?: string | null
    at?: Date
    skipReplyIfUnreplied?: boolean
  }): Promise<AiPauseConversationResolution> {
    const { skipReplyIfUnreplied = false, ...pauseInput } = input
    const resolution = await this.setConversationPause({
      ...pauseInput,
      mode: "running_override",
    })
    await aiDraftRepository.markPendingSkipped({
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      skipReason: "ai_resumed",
      resolvedAt: input.at ?? new Date(),
    })
    if (!(skipReplyIfUnreplied || resolution.paused)) {
      try {
        await aiAgentQueue.add(
          AIJobAction.replyIfUnreplied,
          {
            type: AIJobAction.replyIfUnreplied,
            data: {
              workspaceId: input.workspaceId,
              conversationId: input.conversationId,
            },
          },
          {
            jobId: `reply-if-unreplied-${input.conversationId}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        )
      } catch (err) {
        logger.error(
          {
            err,
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
          },
          "aiPauseService.resumeConversation: failed to enqueue replyIfUnreplied",
        )
      }
    }
    return resolution
  }

  /**
   * A human replied on the conversation: hold the AI for the configured window.
   *
   * Called from BOTH staff paths — a message sent from the inbox (through
   * `createOutgoing`) and a channel echo of one sent elsewhere — so the pause
   * cannot depend on which client delivered the reply. Each message pushes the
   * instant forward again; `0` minutes stores `indefinite` (a human resumes).
   *
   * Deliberately best-effort: the reply has already been stored and queued, so
   * a failure here is logged instead of turning a successful send into an
   * error. `botEnabled`/`botResumeAt` are never touched, no handoff event is
   * emitted, and the conversation's pending drafts are skipped with
   * `staff_replied` — the human answered that turn themselves.
   */
  async recordStaffReply(input: {
    workspaceId: string
    conversationId: string
    pausedByUserId?: string | null
    at?: Date
  }): Promise<void> {
    const { workspaceId, conversationId } = input
    const at = input.at ?? new Date()
    try {
      const [conversation] = await conversationService.findManyByIds({
        workspaceId,
        ids: [conversationId],
        with: { contactInboxes: true },
      })
      if (!conversation) {
        return
      }
      const inboxId =
        pickMostRecentContactInbox(conversation.contactInboxes)?.inboxId ?? null
      const effective = await this.findEffectiveSettings({
        workspaceId,
        inboxId,
      })
      const write = resolveStaffReplyPause({
        enabled: effective.staffReplyAutoPauseEnabled,
        minutes: effective.staffReplyAutoPauseMinutes,
        from: at,
      })
      if (!write) {
        return
      }
      await conversationAiPauseRepository.extendStaffReplyPause({
        workspaceId,
        conversationId,
        mode: write.mode,
        pausedUntil: write.pausedUntil,
        pausedAt: at,
        pausedByUserId: input.pausedByUserId ?? null,
      })
      await aiDraftRepository.markPendingSkipped({
        workspaceId,
        conversationId,
        skipReason: "staff_replied",
        resolvedAt: at,
      })
    } catch (err) {
      logger.warn(
        { err, workspaceId, conversationId },
        "Unable to record the staff-reply AI pause",
      )
    }
  }

  // ─── Expired pauses (auto-resume job) ───────────────────────────────────
  /**
   * Settles every `timed`/`staff_reply` pause whose instant has passed, so the
   * resolved state (and the inbox badge that reads it) flips without waiting
   * for the next inbound message.
   *
   * Bounded per run: at most {@link AI_PAUSE_RESUME_MAX_BATCHES} pages of
   * {@link AI_PAUSE_RESUME_BATCH_SIZE}, oldest instant first. Every write is
   * guarded on the mode and the instant it read, so a second run over the same
   * rows is a no-op and a pause a staff message pushed forward in between is
   * never shortened. `indefinite` and `running_override` are never resumed here
   * (only a human lifts those), and no message is sent.
   */
  async settleExpiredPauses(input?: {
    at?: Date
    batchSize?: number
    maxBatches?: number
  }): Promise<{ settled: number; batches: number }> {
    const at = input?.at ?? new Date()
    const batchSize = input?.batchSize ?? AI_PAUSE_RESUME_BATCH_SIZE
    const maxBatches = input?.maxBatches ?? AI_PAUSE_RESUME_MAX_BATCHES
    let settled = 0
    let batches = 0
    while (batches < maxBatches) {
      const due = await conversationAiPauseRepository.listDueResumes({
        until: at,
        limit: batchSize,
      })
      if (due.length === 0) {
        break
      }
      batches += 1
      for (const row of due) {
        const cleared = await conversationAiPauseRepository.settleExpiredPause({
          workspaceId: row.workspaceId,
          conversationId: row.id,
          until: at,
        })
        if (cleared) {
          settled += 1
        }
      }
      if (due.length < batchSize) {
        break
      }
    }
    return { settled, batches }
  }

  // ─── Effective settings ─────────────────────────────────────────────────
  /**
   * The values that drive one inbox: the workspace row's (or the code defaults')
   * with that channel's overrides applied. `inboxId` omitted = the workspace
   * level.
   */
  private async findEffectiveSettings(input: {
    workspaceId: string
    inboxId?: string | null
  }): Promise<AiPauseEffectiveSettings> {
    const workspace = await this.loadWorkspaceSettings(input.workspaceId)
    const channelRow = input.inboxId
      ? await this.findChannelRow({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
        })
      : null
    return resolveEffectiveSettings({
      workspace: workspace.settings ? settingsValues(workspace.settings) : null,
      channel: channelRow ? settingsValues(channelRow) : null,
    }).settings
  }

  /** The channel's own settings row, or `null` when it overrides nothing. */
  private async findChannelRow(input: {
    workspaceId: string
    inboxId: string
  }): Promise<AiPauseSettingsModel | null> {
    const { channels } = await this.loadChannelSettings(input.workspaceId)
    return channels.find((row) => row.inboxId === input.inboxId) ?? null
  }

  /** The workspace's settings with `AI_PAUSE_DEFAULTS` filled in. */
  async getWorkspaceSettings(workspaceId: string): Promise<{
    settings: AiPauseEffectiveSettings
    isConfigured: boolean
  }> {
    const { settings } = await this.loadWorkspaceSettings(workspaceId)
    const values = settings ? settingsValues(settings) : null
    return {
      settings: resolveEffectiveSettings({ workspace: values, channel: null })
        .settings,
      isConfigured:
        values !== null &&
        Object.values(values).some((value) => value !== null),
    }
  }

  /**
   * A channel's effective settings plus the raw overrides: `source` says whether
   * the channel has a row of its own, and each `null` in `overrides` is a field
   * that inherits from the workspace (sending it back clears it).
   */
  async getChannelSettings(input: {
    workspaceId: string
    inboxId: string
  }): Promise<AiPauseChannelSettings> {
    await this.requireInbox(input)
    const [workspace, channelRow] = await Promise.all([
      this.loadWorkspaceSettings(input.workspaceId),
      this.findChannelRow(input),
    ])
    const { settings, channelOverrides } = resolveEffectiveSettings({
      workspace: workspace.settings ? settingsValues(workspace.settings) : null,
      channel: channelRow ? settingsValues(channelRow) : null,
    })
    return {
      settings,
      source: channelRow ? "channel" : "inherited",
      overrides: channelOverrides,
    }
  }

  /**
   * The inbox, when it belongs to the workspace. A foreign id is "not found" so
   * its existence is never revealed.
   */
  private async requireInbox(input: {
    workspaceId: string
    inboxId: string
  }): Promise<void> {
    const inbox = await inboxService.find({
      where: { id: input.inboxId, workspaceId: input.workspaceId },
    })
    if (!inbox) {
      throw notFoundException("Inbox not found")
    }
  }

  /**
   * Validates a `workingHoursId` an admin attached: it must be a schedule of
   * THIS workspace (a foreign id is "not found", never a cross-tenant read) and
   * must not be an overnight shift (see `assertSingleDayIntervals`).
   */
  private async assertUsableSchedule(input: {
    workspaceId: string
    workingHoursId: string
  }): Promise<void> {
    const schedule = await workingHoursService.findByIdOrFail(input)
    assertSingleDayIntervals(schedule.intervals)
  }

  // ─── Writes: settings ───────────────────────────────────────────────────
  /** Replaces the workspace settings. The kill switch is never touched here. */
  async saveWorkspaceSettings(
    input: SaveAiPauseWorkspaceSettingsInput,
  ): Promise<AiPauseEffectiveSettings> {
    const { workspaceId } = input
    assertMinutes(input.staffReplyAutoPauseMinutes)
    if (input.workingHoursId) {
      await this.assertUsableSchedule({
        workspaceId,
        workingHoursId: input.workingHoursId,
      })
    }
    // Fresh read, not the cached value: this row is both the merge base and
    // what the audit diff reports, and a stale cache would misattribute a
    // change an admin made seconds ago on another tab.
    const before = await aiPauseSettingsRepository.findWorkspace(workspaceId)
    const beforeValues = before ? settingsValues(before) : null
    const saved = await aiPauseSettingsRepository.upsertWorkspace({
      workspaceId,
      staffReplyAutoPauseEnabled: input.staffReplyAutoPauseEnabled,
      staffReplyAutoPauseMinutes: input.staffReplyAutoPauseMinutes,
      workingHoursId: input.workingHoursId,
      scheduleDirection: input.scheduleDirection,
      defaultMode: input.defaultMode,
    })
    await this.invalidateAfterWrite(workspaceId)
    const diff = describeDiff(beforeValues, settingsValues(saved))
    if (diff) {
      await this.audit(
        "update",
        `updated AI pause workspace settings (#${saved.id})${diff}`,
      )
    }
    // The row that was just written IS the answer: re-reading through the
    // (just invalidated) cache would add a round trip and could observe a
    // concurrent write instead of what this call stored.
    return resolveEffectiveSettings({
      workspace: settingsValues(saved),
      channel: null,
    }).settings
  }

  /**
   * Applies a partial channel override. An omitted field keeps its stored value;
   * an explicit `null` clears it back to "inherit from the workspace". Deleting
   * a field an admin never set is a no-op (and writes no audit row).
   */
  async saveChannelSettings(
    input: SaveAiPauseChannelSettingsInput,
  ): Promise<AiPauseChannelSettings> {
    const { workspaceId, inboxId } = input
    await this.requireInbox({ workspaceId, inboxId })
    // Fresh read: a partial write merges onto the stored row, and the diff it
    // audits must describe what was really there.
    const before = await aiPauseSettingsRepository.findChannel({
      workspaceId,
      inboxId,
    })
    const beforeOverrides: AiPauseChannelOverrides = before
      ? {
          staffReplyAutoPauseEnabled: before.staffReplyAutoPauseEnabled,
          staffReplyAutoPauseMinutes: before.staffReplyAutoPauseMinutes,
          workingHoursId: before.workingHoursId,
          scheduleDirection: before.scheduleDirection,
          defaultMode: before.defaultMode,
        }
      : nulls()

    // Every supplied field is written, even when it equals the value this
    // fresh read saw: otherwise a caller's write could vanish behind a
    // concurrent same-field update. Disjoint fields stay untouched, which is
    // the partial-write race the repository must avoid.
    const changes = {
      ...(input.staffReplyAutoPauseEnabled !== undefined && {
        staffReplyAutoPauseEnabled: input.staffReplyAutoPauseEnabled,
      }),
      ...(input.staffReplyAutoPauseMinutes !== undefined && {
        staffReplyAutoPauseMinutes: input.staffReplyAutoPauseMinutes,
      }),
      ...(input.workingHoursId !== undefined && {
        workingHoursId: input.workingHoursId,
      }),
      ...(input.scheduleDirection !== undefined && {
        scheduleDirection: input.scheduleDirection,
      }),
      ...(input.defaultMode !== undefined && {
        defaultMode: input.defaultMode,
      }),
    }
    if (Object.keys(changes).length === 0) {
      return this.getChannelSettings({ workspaceId, inboxId })
    }
    if (
      changes.staffReplyAutoPauseMinutes !== undefined &&
      changes.staffReplyAutoPauseMinutes !== null
    ) {
      assertMinutes(changes.staffReplyAutoPauseMinutes)
    }
    if (changes.workingHoursId) {
      await this.assertUsableSchedule({
        workspaceId,
        workingHoursId: changes.workingHoursId,
      })
    }

    const saved = await aiPauseSettingsRepository.upsertChannel({
      workspaceId,
      inboxId,
      ...changes,
    })
    await this.invalidateAfterWrite(workspaceId)
    const diff = describeDiff(beforeOverrides, settingsValues(saved))
    if (diff) {
      await this.audit(
        "update",
        `updated AI pause channel settings (#${saved.id})${diff}`,
      )
    }
    const workspace = await this.loadWorkspaceSettings(workspaceId)
    const { settings, channelOverrides } = resolveEffectiveSettings({
      workspace: workspace.settings ? settingsValues(workspace.settings) : null,
      channel: settingsValues(saved),
    })
    return { settings, source: "channel", overrides: channelOverrides }
  }

  /**
   * Clears every channel override back to inherited. A channel that has no row
   * already inherits everything, so that case neither writes nor audits.
   */
  async clearChannelSettings(input: {
    workspaceId: string
    inboxId: string
  }): Promise<AiPauseChannelSettings> {
    const { workspaceId, inboxId } = input
    await this.requireInbox({ workspaceId, inboxId })
    const before = await aiPauseSettingsRepository.findChannel({
      workspaceId,
      inboxId,
    })
    const cleared = await aiPauseSettingsRepository.clearChannelOverrides({
      workspaceId,
      inboxId,
    })
    if (cleared) {
      await this.invalidateAfterWrite(workspaceId)
      const diff = describeDiff(
        before
          ? {
              staffReplyAutoPauseEnabled: before.staffReplyAutoPauseEnabled,
              staffReplyAutoPauseMinutes: before.staffReplyAutoPauseMinutes,
              workingHoursId: before.workingHoursId,
              scheduleDirection: before.scheduleDirection,
              defaultMode: before.defaultMode,
            }
          : nulls(),
        nulls(),
      )
      if (diff) {
        await this.audit(
          "update",
          `cleared AI pause channel settings (#${cleared.id})${diff}`,
        )
      }
    }
    return this.getChannelSettings({ workspaceId, inboxId })
  }

  // ─── Kill switch ────────────────────────────────────────────────────────
  /** The workspace kill switch; `enabled: false` when nobody ever set it. */
  async getKillSwitch(workspaceId: string): Promise<AiPauseKillSwitch> {
    // A fresh row read, not the resolver's cached settings: an admin looking at
    // the switch must see what the switch is, not what it was up to 5 minutes
    // ago. It is one primary-key row, only on this settings screen.
    const row = await aiPauseSettingsRepository.findWorkspace(workspaceId)
    return {
      enabled: row?.killSwitchEnabled === true,
      enabledAt: row?.killSwitchEnabledAt ?? null,
      enabledByUserId: row?.killSwitchEnabledByUserId ?? null,
      reason: row?.killSwitchReason ?? null,
    }
  }

  /**
   * Stops the workspace's AI agents for every conversation. Records the actor,
   * the instant and an optional reason. Re-enabling an already-enabled switch
   * keeps the original actor/instant and writes no second audit row.
   */
  async enableKillSwitch(input: {
    workspaceId: string
    enabledByUserId?: string | null
    reason?: string | null
    at?: Date
  }): Promise<AiPauseKillSwitch> {
    const before = await this.getKillSwitch(input.workspaceId)
    const reason = input.reason?.trim() || null
    if (before.enabled) {
      return before
    }
    await aiPauseSettingsRepository.setKillSwitch({
      workspaceId: input.workspaceId,
      enabled: true,
      enabledAt: input.at ?? new Date(),
      enabledByUserId: input.enabledByUserId ?? null,
      reason,
    })
    await this.invalidateAfterWrite(input.workspaceId)
    await this.audit(
      "update",
      `enabled the AI pause kill switch${reason ? `: ${reason}` : ""}`,
    )
    return this.getKillSwitch(input.workspaceId)
  }

  /** Lets the AI reply again. Clearing an already-off switch is a no-op. */
  async disableKillSwitch(input: {
    workspaceId: string
  }): Promise<AiPauseKillSwitch> {
    const before = await this.getKillSwitch(input.workspaceId)
    if (!before.enabled) {
      return before
    }
    await aiPauseSettingsRepository.setKillSwitch({
      workspaceId: input.workspaceId,
      enabled: false,
    })
    await this.invalidateAfterWrite(input.workspaceId)
    await this.audit("update", "disabled the AI pause kill switch")
    return this.getKillSwitch(input.workspaceId)
  }

  // ─── Helpers ────────────────────────────────────────────────────────────
  /**
   * "Pause until end of day" in the workspace timezone (23:59:59). Exposed so the
   * API layer computes the same instant the resolver reads.
   */
  async endOfDayInWorkspace(input: {
    workspaceId: string
    at?: Date
  }): Promise<Date> {
    const workspace = await workspaceService.find({
      where: { id: input.workspaceId },
    })
    return endOfLocalDay(
      input.at ?? new Date(),
      resolveWorkingHoursTimezone(workspace ?? { id: input.workspaceId }),
    )
  }

  /** The code defaults, for a UI that renders an unconfigured workspace. */
  get defaults(): typeof AI_PAUSE_DEFAULTS {
    return AI_PAUSE_DEFAULTS
  }
}

/** `field: before -> after` for every column that actually changed. */
function describeDiff(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string {
  if (!(before || after)) {
    return ""
  }
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ])
  const changes = [...keys]
    .filter((key) => (before?.[key] ?? null) !== (after?.[key] ?? null))
    .sort((a, b) => a.localeCompare(b))
    .map(
      (key) =>
        `${key}: ${JSON.stringify(before?.[key] ?? null)} -> ${JSON.stringify(
          after?.[key] ?? null,
        )}`,
    )
  return changes.length > 0 ? ` [${changes.join(", ")}]` : ""
}

export const aiPauseService = new AiPauseService()
