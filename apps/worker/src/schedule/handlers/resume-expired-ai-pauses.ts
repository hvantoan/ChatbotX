import { aiPauseService } from "@inboxos.io/business"
import { getChildLogger } from "@inboxos.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@inboxos.io/redis"

const LOCK_KEY = "schedule:resume-expired-ai-pauses"
const log = getChildLogger("resume-expired-ai-pauses")
const LOCK_TTL_SECONDS = 5 * 60
const LOCK_ACQUIRE_RETRY_SECONDS = 5
let isResumeExpiredAiPausesRunning = false

/**
 * Settles every `timed`/`staff_reply` AI pause whose instant has passed, so the
 * resolved state (and the inbox badge that reads it) flips on time instead of
 * waiting for the next inbound message on that conversation.
 *
 * The scan is bounded per run (`AI_PAUSE_RESUME_BATCH_SIZE` rows per page, at
 * most `AI_PAUSE_RESUME_MAX_BATCHES` pages) and each settlement is a guarded,
 * workspace-scoped update, so a second run over the same rows is a no-op and a
 * pause a staff message pushed forward in between is never shortened. Nothing
 * here sends a message, and `indefinite`/`running_override` are never resumed.
 * Logs only when something was actually settled.
 */
export async function resumeExpiredAiPauses(): Promise<void> {
  if (isResumeExpiredAiPausesRunning) {
    log.warn(
      "resumeExpiredAiPauses: skipped because a local run is still in progress",
    )
    return
  }

  isResumeExpiredAiPausesRunning = true
  try {
    await distributedLock.runExclusive({
      key: LOCK_KEY,
      timeoutInSeconds: LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: LOCK_ACQUIRE_RETRY_SECONDS,
      fn: async () => {
        const { settled, batches } = await aiPauseService.settleExpiredPauses()

        if (settled > 0) {
          log.info(
            { settled, batches },
            "resumeExpiredAiPauses: expired AI pauses settled",
          )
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
        "resumeExpiredAiPauses: skipped because another run still holds the lock",
      )
      return
    }

    throw err
  } finally {
    isResumeExpiredAiPausesRunning = false
  }
}
