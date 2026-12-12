import {
  AI_PROVIDER_MAX_RETRIES,
  AI_PROVIDER_RETRY_BACKOFF_MS,
  isInvalidApiKeyError,
} from "@inboxos.io/ai"
import { logger } from "../../../lib/logger"
import { isRetryable } from "./http-retry"
import { recordProviderHealth } from "./provider-health"

export {
  AI_PROVIDER_MAX_RETRIES,
  AI_PROVIDER_RETRY_BACKOFF_MS,
} from "@inboxos.io/ai"

/**
 * CB-77: one provider gets its own retries before the chain fails over.
 *
 * Every attempt of a reply chain is short (15s step / 30s total), so a provider
 * that is briefly rate limited or drops a socket no longer throws away the
 * whole fallback list: it is retried in place with the fixed 5s → 30s → 90s
 * backoff, and only then is the next provider tried. Permanent failures (a bad
 * API key, a model that does not exist, a malformed request) skip the backoff
 * entirely — waiting 125s to fail the same way is pure latency.
 */
export type ProviderErrorClassification = {
  /** Give the same provider another attempt after the backoff. */
  retryable: boolean
  /** Short, log-friendly cause: `invalid_api_key`, `http_429`, `empty_completion`, … */
  reason: string
}

/**
 * HTTP statuses that mean "this request will never succeed on this provider":
 * the key is wrong, the model is gone, or the payload itself is rejected.
 * 429 and 5xx are intentionally absent — those are the retryable half.
 */
const PERMANENT_HTTP_STATUSES = new Set([400, 401, 403, 404, 422])

/** A request cut short by the transport, not answered by the provider. */
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429])

const CONTEXT_LENGTH_PATTERN =
  /context[ _-]?length|maximum context|too many tokens|prompt is too long|reduce the length|token limit/i

const TRANSIENT_ERROR_NAMES = new Set(["TimeoutError", "AbortError"])
const TRANSIENT_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
])

/**
 * Reads the HTTP status out of every error shape this worker actually sees: the
 * AI SDK's `APICallError` (`statusCode`), the channel integrations' flat
 * `httpStatusCode` wrapper, a ky-style `error.response.status`, and a
 * normalised error that kept a bare `status`. `undefined` means the failure
 * never carried a status.
 */
function readHttpStatus(error: unknown): number | undefined {
  if (error == null || typeof error !== "object") {
    return
  }
  const candidate = error as {
    httpStatusCode?: unknown
    response?: { status?: unknown }
    status?: unknown
    statusCode?: unknown
  }
  for (const value of [
    candidate.httpStatusCode,
    candidate.statusCode,
    candidate.status,
    candidate.response?.status,
  ]) {
    if (typeof value === "number") {
      return value
    }
  }
  return
}

function readTransientSignature(error: unknown): boolean {
  if (error == null || typeof error !== "object") {
    return false
  }
  const { name, code } = error as { code?: unknown; name?: unknown }
  return (
    (typeof name === "string" && TRANSIENT_ERROR_NAMES.has(name)) ||
    (typeof code === "string" && TRANSIENT_ERROR_CODES.has(code))
  )
}

/**
 * Whether a provider failure is worth another attempt on the same provider, and
 * why. Anything unrecognised is treated as retryable: a bounded retry on a
 * provider that might recover is cheap next to dropping the customer's answer,
 * and the 245s per-provider budget still caps it.
 */
export function classifyProviderError(
  error: unknown,
): ProviderErrorClassification {
  // Checked before the status table: Gemini reports a bad key as 400
  // `INVALID_ARGUMENT` with `API_KEY_INVALID` in the body.
  if (isInvalidApiKeyError(error)) {
    return { retryable: false, reason: "invalid_api_key" }
  }

  // Checked before the status table too: a wrapped transport failure is stamped
  // with a permanent-looking fallback status by the channel integrations.
  if (isRetryable(error)) {
    return { retryable: true, reason: `retryable_${describeOrigin(error)}` }
  }

  if (
    readTransientSignature(error) ||
    readTransientSignature((error as { cause?: unknown } | null)?.cause)
  ) {
    return { retryable: true, reason: "transport_timeout" }
  }

  const status = readHttpStatus(error)
  if (status !== undefined) {
    if (RETRYABLE_HTTP_STATUSES.has(status) || status >= 500) {
      return { retryable: true, reason: `http_${status}` }
    }
    if (PERMANENT_HTTP_STATUSES.has(status)) {
      return { retryable: false, reason: `http_${status}` }
    }
  }

  const message = error instanceof Error ? error.message : ""
  if (CONTEXT_LENGTH_PATTERN.test(message)) {
    // The same prompt will overflow the same provider again; shrinking it is a
    // different job, so hand the turn to the next provider immediately.
    return { retryable: false, reason: "context_length" }
  }

  return { retryable: true, reason: "unknown_failure" }
}

function describeOrigin(error: unknown): string {
  const status = readHttpStatus(error)
  if (status !== undefined) {
    return `http_${status}`
  }
  return "transport"
}

/** One attempt's verdict, produced by the caller's `attempt` callback. */
export type ProviderAttemptOutcome<T> =
  /** The attempt delivered; the chain is done. */
  | { status: "success"; value: T }
  /** Customer-visible or irreversible state changed; stop the whole chain. */
  | { status: "stop"; value?: T }
  /** Retry this provider after the next backoff delay. */
  | { status: "retry"; reason: string }
  /** Do not retry this provider; move to the next one right away. */
  | { status: "next-provider"; reason: string; value?: T }

/** Why a retry chain stopped before its provider was given a fair chance. */
export type ProviderRetryAbortReason =
  /** A side effect landed between attempts; a retry would duplicate it. */
  | "side_effect"
  /** The conversation is no longer the AI's to answer (paused, bot off). */
  | "paused"

export type ProviderRetryResult<T> =
  | { status: "success"; value: T; retryCount: number }
  | { status: "stopped"; value?: T; retryCount: number }
  | { status: "next-provider"; reason: string; value?: T; retryCount: number }
  | { status: "exhausted"; reason: string; retryCount: number }
  | {
      status: "aborted"
      reason: ProviderRetryAbortReason
      retryCount: number
    }

/** Re-checked after the backoff sleep, before the retry actually runs. */
export type BeforeProviderRetryDecision =
  | { continue: true }
  | { abort: ProviderRetryAbortReason; detail?: string }

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

export type RunProviderWithRetryOptions<T> = {
  provider: string
  providerIndex: number
  conversationId: string
  workspaceId: string
  logPrefix: string
  /**
   * Khóa sức khỏe provider (CB-79). Mặc định là `provider`; entry
   * OpenAI-compatible phải truyền khóa riêng theo kết nối.
   */
  providerKey?: string
  /** Runs one attempt of this provider. `retryAttempt` is 0 for the first try. */
  attempt: (context: {
    retryAttempt: number
  }) => Promise<ProviderAttemptOutcome<T>>
  /**
   * Runs after the backoff sleep and before the next attempt. Returning `abort`
   * ends the whole chain, so a paused conversation or a landed side effect
   * cannot be answered by a retry.
   */
  beforeRetry?: (context: {
    backoffMs: number
    retryAttempt: number
  }) => Promise<BeforeProviderRetryDecision>
  /** Injectable for deterministic tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>
  /** Defaults to `AI_PROVIDER_RETRY_BACKOFF_MS`. */
  backoffMs?: readonly number[]
}

/**
 * Runs one provider until it succeeds, is abandoned, or spends its retry
 * budget. The caller owns what "success" means, so the same loop serves the live
 * DM reply, the generate-only reply and the AI agent runner.
 */
export async function runProviderWithRetry<T>(
  options: RunProviderWithRetryOptions<T>,
): Promise<ProviderRetryResult<T>> {
  const { provider, providerIndex, conversationId, workspaceId, logPrefix } =
    options
  const backoffMs = options.backoffMs ?? AI_PROVIDER_RETRY_BACKOFF_MS
  const maxRetries = Math.min(backoffMs.length, AI_PROVIDER_MAX_RETRIES)
  const sleep = options.sleep ?? defaultSleep

  for (let retryAttempt = 0; retryAttempt <= maxRetries; retryAttempt += 1) {
    const attemptStartedAt = Date.now()
    const outcome = await options.attempt({ retryAttempt })
    const durationMs = Date.now() - attemptStartedAt

    if (outcome.status === "success") {
      await recordProviderHealth({
        workspaceId,
        provider,
        providerKey: options.providerKey ?? provider,
        outcome: { status: "success" },
      })
      return {
        status: "success",
        value: outcome.value,
        retryCount: retryAttempt,
      }
    }
    if (outcome.status === "stop") {
      return {
        status: "stopped",
        value: outcome.value,
        retryCount: retryAttempt,
      }
    }

    if (outcome.status === "next-provider") {
      logger.warn(
        {
          conversationId,
          workspaceId,
          provider,
          providerIndex,
          retryAttempt,
          durationMs,
          reason: outcome.reason,
        },
        `${logPrefix} provider not retried`,
      )
      await recordProviderHealth({
        workspaceId,
        provider,
        providerKey: options.providerKey ?? provider,
        outcome: { status: "failed", reason: outcome.reason },
      })
      return {
        status: "next-provider",
        reason: outcome.reason,
        value: outcome.value,
        retryCount: retryAttempt,
      }
    }

    const delayMs = backoffMs[retryAttempt]
    if (retryAttempt >= maxRetries || delayMs === undefined) {
      logger.warn(
        {
          conversationId,
          workspaceId,
          provider,
          providerIndex,
          retryAttempt,
          durationMs,
          reason: outcome.reason,
          maxRetries,
        },
        `${logPrefix} provider retry budget exhausted, failing over`,
      )
      await recordProviderHealth({
        workspaceId,
        provider,
        providerKey: options.providerKey ?? provider,
        outcome: { status: "failed", reason: outcome.reason },
      })
      return {
        status: "exhausted",
        reason: outcome.reason,
        retryCount: retryAttempt,
      }
    }

    logger.warn(
      {
        conversationId,
        workspaceId,
        provider,
        providerIndex,
        retryAttempt,
        backoffMs: delayMs,
        durationMs,
        reason: outcome.reason,
      },
      `${logPrefix} retrying provider after backoff`,
    )
    await sleep(delayMs)

    const decision = (await options.beforeRetry?.({
      backoffMs: delayMs,
      retryAttempt,
    })) ?? { continue: true }
    if ("abort" in decision) {
      logger.warn(
        {
          conversationId,
          workspaceId,
          provider,
          providerIndex,
          retryAttempt,
          backoffMs: delayMs,
          reason: decision.abort,
          detail: decision.detail,
        },
        `${logPrefix} retry abandoned after backoff`,
      )
      return {
        status: "aborted",
        reason: decision.abort,
        retryCount: retryAttempt,
      }
    }
  }

  // Unreachable: the loop returns on the last retry above.
  return { status: "exhausted", reason: "unreachable", retryCount: maxRetries }
}
