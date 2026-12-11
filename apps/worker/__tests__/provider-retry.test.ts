import { describe, expect, test, vi } from "vitest"
import {
  classifyProviderError,
  runProviderWithRetry,
} from "../src/integration/handlers/shared/provider-retry"

// ---------------------------------------------------------------------------
// CB-77: per-provider retries with the fixed 5s → 30s → 90s backoff.
//
// The schedule is the product decision, so the tests pin the exact delays and
// the exact retry count instead of "some backoff happened". Sleeping is injected
// so the suite runs in milliseconds.
// ---------------------------------------------------------------------------

const retryContext = {
  conversationId: "conv-1",
  workspaceId: "ws-1",
  provider: "openai",
  providerIndex: 0,
  logPrefix: "[test]",
}

const sleepSpy = () => {
  const delays: number[] = []
  return {
    delays,
    sleep: (ms: number) => {
      delays.push(ms)
      return Promise.resolve()
    },
  }
}

describe("classifyProviderError", () => {
  test("treats a rate limit, a 5xx and a dropped socket as retryable", () => {
    expect(classifyProviderError({ statusCode: 429 })).toEqual({
      retryable: true,
      reason: "http_429",
    })
    expect(classifyProviderError({ httpStatusCode: 503 })).toEqual({
      retryable: true,
      reason: "http_503",
    })
    // A wrapped transport failure goes through `isRetryable` first, because the
    // channel integrations stamp it with a permanent-looking fallback status.
    expect(classifyProviderError({ code: "ECONNRESET" })).toEqual({
      retryable: true,
      reason: "retryable_transport",
    })
    expect(
      classifyProviderError(
        new Error("fetch failed", { cause: { code: "ETIMEDOUT" } }),
      ),
    ).toEqual({ retryable: true, reason: "retryable_transport" })
  })

  test("treats a per-attempt timeout as retryable", () => {
    const timeout = new Error("The operation was aborted")
    timeout.name = "TimeoutError"
    expect(classifyProviderError(timeout).retryable).toBe(true)
  })

  test("treats a rejected key or request as permanent", () => {
    expect(classifyProviderError({ statusCode: 401 })).toEqual({
      retryable: false,
      reason: "http_401",
    })
    expect(classifyProviderError({ statusCode: 403 }).retryable).toBe(false)
    expect(classifyProviderError({ statusCode: 404 }).retryable).toBe(false)
    expect(classifyProviderError({ statusCode: 422 }).retryable).toBe(false)
    expect(classifyProviderError({ statusCode: 400 }).retryable).toBe(false)
  })

  test("treats an overflowing prompt as permanent", () => {
    expect(
      classifyProviderError(
        new Error("This model's maximum context length is 8192 tokens"),
      ),
    ).toEqual({ retryable: false, reason: "context_length" })
  })

  test("retries an unrecognised failure rather than dropping the answer", () => {
    expect(classifyProviderError(new Error("something odd"))).toEqual({
      retryable: true,
      reason: "unknown_failure",
    })
  })
})

describe("runProviderWithRetry", () => {
  test("retries the same provider three times at 5s, 30s and 90s", async () => {
    const { delays, sleep } = sleepSpy()
    const attempt = vi.fn(async () => ({
      status: "retry" as const,
      reason: "http_503",
    }))

    const result = await runProviderWithRetry({
      ...retryContext,
      attempt,
      sleep,
    })

    expect(attempt).toHaveBeenCalledTimes(4)
    expect(delays).toEqual([5000, 30_000, 90_000])
    expect(result).toMatchObject({ status: "exhausted", retryCount: 3 })
  })

  test("stops retrying as soon as an attempt succeeds", async () => {
    const { delays, sleep } = sleepSpy()
    let attemptCount = 0

    const result = await runProviderWithRetry<string>({
      ...retryContext,
      sleep,
      attempt: ({ retryAttempt }) => {
        attemptCount += 1
        expect(retryAttempt).toBe(attemptCount - 1)
        return Promise.resolve(
          attemptCount === 3
            ? { status: "success" as const, value: "answer" }
            : { status: "retry" as const, reason: "empty_completion" },
        )
      },
    })

    expect(result).toEqual({
      status: "success",
      value: "answer",
      retryCount: 2,
    })
    expect(delays).toEqual([5000, 30_000])
  })

  test("skips every backoff for a permanent failure", async () => {
    const { delays, sleep } = sleepSpy()
    const attempt = vi.fn(async () => ({
      status: "next-provider" as const,
      reason: "http_401",
    }))

    const result = await runProviderWithRetry({
      ...retryContext,
      attempt,
      sleep,
    })

    expect(attempt).toHaveBeenCalledTimes(1)
    expect(delays).toEqual([])
    expect(result).toMatchObject({
      status: "next-provider",
      reason: "http_401",
    })
  })

  test("stops the whole chain without sleeping when a side effect lands", async () => {
    const { delays, sleep } = sleepSpy()
    const attempt = vi.fn(async () => ({
      status: "stop" as const,
      value: "delivered",
    }))

    const result = await runProviderWithRetry({
      ...retryContext,
      attempt,
      sleep,
    })

    expect(attempt).toHaveBeenCalledTimes(1)
    expect(delays).toEqual([])
    expect(result).toEqual({
      status: "stopped",
      value: "delivered",
      retryCount: 0,
    })
  })

  test("runs the re-check after the sleep and aborts the retry", async () => {
    const { delays, sleep } = sleepSpy()
    const attempt = vi.fn(async () => ({
      status: "retry" as const,
      reason: "http_429",
    }))
    const beforeRetry = vi.fn(async () => ({
      abort: "paused" as const,
      detail: "staff_reply",
    }))

    const result = await runProviderWithRetry({
      ...retryContext,
      attempt,
      beforeRetry,
      sleep,
    })

    expect(attempt).toHaveBeenCalledTimes(1)
    expect(delays).toEqual([5000])
    expect(beforeRetry).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      status: "aborted",
      reason: "paused",
      retryCount: 0,
    })
  })

  test("keeps the next-provider value for a deferred fallback candidate", async () => {
    const { sleep } = sleepSpy()

    const result = await runProviderWithRetry<string>({
      ...retryContext,
      sleep,
      attempt: async () => ({
        status: "next-provider" as const,
        reason: "tool_activity_without_text",
        value: "partial",
      }),
    })

    expect(result).toMatchObject({
      status: "next-provider",
      value: "partial",
    })
  })
})
