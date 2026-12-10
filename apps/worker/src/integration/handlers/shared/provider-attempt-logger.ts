import type { logger as workerLogger } from "../../../lib/logger"

type WorkerLogger = typeof workerLogger

// Threshold for promoting a single provider attempt's log from `debug` to
// `warn` so slow calls stay visible in prod (LOG_LEVEL defaults to "info").
// Stays below `aiProviderAttemptTimeouts.firstChunkMs` (15s) so an attempt that
// is about to be aborted is still observable, instead of only the abort.
export const SLOW_PROVIDER_ATTEMPT_MS = 10_000

export function logProviderAttempt(
  logger: WorkerLogger,
  durationMs: number,
  payload: Record<string, unknown>,
  logMessage: string,
): void {
  // `debug` is dropped by default in prod (LOG_LEVEL defaults to "info"),
  // so promote to `warn` when the attempt is slow.
  if (durationMs > SLOW_PROVIDER_ATTEMPT_MS) {
    logger.warn(payload, `${logMessage} (slow)`)
  } else {
    logger.debug(payload, logMessage)
  }
}
