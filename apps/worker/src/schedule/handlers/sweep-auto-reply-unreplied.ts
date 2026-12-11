import { enqueueAutomatedResponseJob } from "@inboxos.io/automated-response"
import {
  type AutoReplyUnrepliedCandidate,
  type AutoReplyUnrepliedWorkspace,
  aiPauseService,
  autoReplyUnrepliedService,
} from "@inboxos.io/business"
import { getChildLogger } from "@inboxos.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@inboxos.io/redis"

const LOCK_KEY = "schedule:sweep-auto-reply-unreplied"
const log = getChildLogger("sweep-auto-reply-unreplied")
const LOCK_TTL_SECONDS = 5 * 60
const LOCK_ACQUIRE_RETRY_SECONDS = 5

/**
 * Never race the live inbound path: a message younger than this is still the
 * automated-response job's to answer (and its smart response delay may not
 * have elapsed yet). Anything the live path drops reappears 2 minutes later.
 */
const MIN_MESSAGE_AGE_MS = 2 * 60 * 1000
/** Conversations re-queued per workspace per scan (a runaway guard, not a rate limit). */
const MAX_ENQUEUED_PER_WORKSPACE = 50
/** Candidate page size — one query's row count stays bounded. */
const CANDIDATE_PAGE_SIZE = 50
/**
 * Row budget per workspace per scan. Media-only messages never become
 * answerable and keep sitting at the top of the window, so the scan stops
 * reading rather than walking a large backlog of them every 5 minutes.
 */
const MAX_EXAMINED_PER_WORKSPACE = 500
/** The per-message marker outlives the lookback window, and at least a day. */
const MARKER_TTL_FLOOR_SECONDS = 24 * 60 * 60
const MARKER_TTL_GRACE_SECONDS = 60 * 60
/** The SimpleQueue list only has to survive the job's first attempt. */
const MESSAGE_QUEUE_TTL_SECONDS = 60 * 60
const HOUR_MS = 60 * 60 * 1000

let isSweepAutoReplyUnrepliedRunning = false

type ScanTotals = {
  workspaces: number
  scanned: number
  skippedBotOff: number
  skippedPaused: number
  skippedDuplicate: number
  skippedNoText: number
  enqueued: number
}

const markerKey = (workspaceId: string, messageId: string) =>
  `auto-reply-unreplied:${workspaceId}:${messageId}`

const resolvePausedByConversation = async (
  workspaceId: string,
  candidates: AutoReplyUnrepliedCandidate[],
): Promise<Map<string, boolean>> => {
  // One bulk resolve per page instead of one resolver call per conversation:
  // same decision (`aiPauseService.resolve` is `resolveMany` with one id), a
  // fixed handful of reads per page.
  const conversationIds = candidates
    .filter((candidate) => candidate.botEnabled)
    .map((candidate) => candidate.conversationId)
  if (conversationIds.length === 0) {
    return new Map()
  }

  const states = await aiPauseService.resolveMany({
    workspaceId,
    conversationIds,
  })
  return new Map(
    conversationIds.map((conversationId, index) => [
      conversationId,
      states[index]?.paused ?? false,
    ]),
  )
}

const scanWorkspace = async (props: {
  workspace: AutoReplyUnrepliedWorkspace
  now: Date
  totals: ScanTotals
}): Promise<void> => {
  const { workspace, now, totals } = props
  const windowStart = new Date(now.getTime() - workspace.windowHours * HOUR_MS)
  const olderThan = new Date(now.getTime() - MIN_MESSAGE_AGE_MS)
  const markerTtlSeconds =
    Math.max(workspace.windowHours * 60 * 60, MARKER_TTL_FLOOR_SECONDS) +
    MARKER_TTL_GRACE_SECONDS

  let cursor: { createdAt: Date; messageId: string } | undefined
  let examined = 0
  let enqueued = 0

  while (
    enqueued < MAX_ENQUEUED_PER_WORKSPACE &&
    examined < MAX_EXAMINED_PER_WORKSPACE
  ) {
    const candidates = await autoReplyUnrepliedService.findCandidates({
      workspaceId: workspace.id,
      windowStart,
      olderThan,
      cursor,
      limit: CANDIDATE_PAGE_SIZE,
    })
    if (candidates.length === 0) {
      return
    }

    examined += candidates.length
    const last = candidates.at(-1)
    if (last) {
      cursor = { createdAt: last.createdAt, messageId: last.messageId }
    }

    const pausedByConversation = await resolvePausedByConversation(
      workspace.id,
      candidates,
    )

    for (const candidate of candidates) {
      if (enqueued >= MAX_ENQUEUED_PER_WORKSPACE) {
        break
      }
      totals.scanned += 1

      // A bare photo/voice note/file is never answered here — the live path
      // only queues one when an inbound keyword rule matches it.
      if (!candidate.hasAnswerableContent) {
        totals.skippedNoText += 1
        continue
      }
      if (!candidate.botEnabled) {
        totals.skippedBotOff += 1
        continue
      }
      // Catch-up is the point (a message that arrived while the AI was paused
      // is answered once it may reply again), but a conversation that is
      // paused right now still waits.
      if (pausedByConversation.get(candidate.conversationId)) {
        totals.skippedPaused += 1
        continue
      }

      // Written BEFORE the enqueue on purpose: one attempt per message per
      // marker TTL, however many runs happen, so a permanently failing message
      // cannot spin. A failed enqueue keeps the marker.
      const claimed = await distributedStore.setNumberIfNotExists(
        markerKey(workspace.id, candidate.messageId),
        1,
        markerTtlSeconds,
      )
      if (!claimed) {
        totals.skippedDuplicate += 1
        continue
      }

      try {
        await enqueueAutomatedResponseJob({
          conversationId: candidate.conversationId,
          contactInboxId: candidate.contactInboxId,
          messageId: candidate.messageId,
          // The message is already minutes old; no smart response delay.
          delayMs: 0,
          dedupeTtlMs: markerTtlSeconds * 1000,
          messageQueueTtlSeconds: MESSAGE_QUEUE_TTL_SECONDS,
        })
        enqueued += 1
        totals.enqueued += 1
      } catch (err) {
        log.error(
          {
            err,
            workspaceId: workspace.id,
            conversationId: candidate.conversationId,
            messageId: candidate.messageId,
          },
          "sweepAutoReplyUnreplied: failed to enqueue the automated response",
        )
      }
    }

    if (candidates.length < CANDIDATE_PAGE_SIZE) {
      return
    }
  }
}

/**
 * Re-queues the automated response of every conversation whose latest message
 * is a contact message nothing answered (CB-76), for each workspace that
 * switched the sweep on.
 *
 * Runs every 5 minutes under a distributed lock. With no workspace switched on
 * it short-circuits before reading any conversation. The work itself is the
 * existing pipeline: the same job id, dedupe key and SimpleQueue entry the live
 * inbound path writes, and the job re-checks the bot switch and the AI pause
 * when it runs, so nothing here can send a message the live path would not.
 * Logs one line per scan that actually scanned something.
 */
export async function sweepAutoReplyUnreplied(): Promise<void> {
  if (isSweepAutoReplyUnrepliedRunning) {
    log.warn(
      "sweepAutoReplyUnreplied: skipped because a local run is still in progress",
    )
    return
  }

  isSweepAutoReplyUnrepliedRunning = true
  try {
    await distributedLock.runExclusive({
      key: LOCK_KEY,
      timeoutInSeconds: LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: LOCK_ACQUIRE_RETRY_SECONDS,
      fn: async () => {
        const workspaces =
          await autoReplyUnrepliedService.listEnabledWorkspaces()
        if (workspaces.length === 0) {
          return
        }

        const now = new Date()
        const totals: ScanTotals = {
          workspaces: workspaces.length,
          scanned: 0,
          skippedBotOff: 0,
          skippedPaused: 0,
          skippedDuplicate: 0,
          skippedNoText: 0,
          enqueued: 0,
        }

        for (const workspace of workspaces) {
          await scanWorkspace({ workspace, now, totals })
        }

        if (totals.scanned > 0) {
          log.info(totals, "sweepAutoReplyUnreplied: scan finished")
        }
      },
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, LOCK_KEY) &&
      (await distributedStore.exists(LOCK_KEY))
    ) {
      log.warn(
        { err },
        "sweepAutoReplyUnreplied: skipped because another run still holds the lock",
      )
      return
    }

    throw err
  } finally {
    isSweepAutoReplyUnrepliedRunning = false
  }
}
