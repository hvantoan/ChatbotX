import { streamText } from "ai"
import { MockLanguageModelV4, simulateReadableStream } from "ai/test"
import { describe, expect, test } from "vitest"
import {
  AI_PROVIDER_CHAIN_MAX_ATTEMPTS,
  AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS,
  AI_PROVIDER_MAX_RETRIES,
  AI_PROVIDER_RETRY_BACKOFF_MS,
  aiProviderAttemptTimeouts,
  aiProviderChainTimeoutMs,
  aiProviderRetryBudgetMs,
  aiTimeouts,
} from "../src/constants"

// ---------------------------------------------------------------------------
// CB-80: one isolated, short budget per provider attempt. A hanging step is cut
// after 15s so the chain can move to the next provider, while the 30s total
// still leaves room for a multi-step tool call.
// ---------------------------------------------------------------------------

const finishChunk = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
} as const

const readText = async (textStream: AsyncIterable<string>) => {
  let text = ""
  for await (const part of textStream) {
    text += part
  }
  return text
}

describe("aiProviderAttemptTimeouts", () => {
  test("cuts a hanging step at 15s and a whole attempt at 30s", () => {
    expect(aiProviderAttemptTimeouts).toEqual({
      firstChunkMs: 15_000,
      chunkMs: 15_000,
      stepMs: 15_000,
      totalMs: 30_000,
    })
  })

  test("fits two tool steps inside one attempt", () => {
    expect(aiProviderAttemptTimeouts.firstChunkMs).toBeLessThanOrEqual(
      aiProviderAttemptTimeouts.stepMs,
    )
    expect(aiProviderAttemptTimeouts.stepMs).toBeLessThanOrEqual(
      aiProviderAttemptTimeouts.totalMs,
    )
    // A tool call plus the answer written after its result is two steps.
    expect(aiProviderAttemptTimeouts.totalMs).toBeGreaterThanOrEqual(
      2 * aiProviderAttemptTimeouts.stepMs,
    )
  })

  test("keeps the heavy-handler budgets unchanged", () => {
    // Image analysis, transcription and the master agent are not part of a
    // chat-reply failover chain and keep their generous budgets.
    expect(aiTimeouts).toEqual({
      aiTotal: 120_000,
      aiStep: 60_000,
      aiChunk: 30_000,
      aiFirstChunk: 30_000,
      httpDefault: 30_000,
      mcpList: 30_000,
      mcpCall: 60_000,
    })
  })

  test("bounds a whole reply chain so a lock lease can cover it", () => {
    expect(AI_PROVIDER_CHAIN_MAX_ATTEMPTS).toBe(5)
    expect(aiProviderChainTimeoutMs).toBe(
      Math.min(
        aiProviderRetryBudgetMs * AI_PROVIDER_CHAIN_MAX_ATTEMPTS,
        AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS,
      ),
    )
    // CB-77: a chain may retry each provider, so the honest worst case is no
    // longer one attempt per provider.
    expect(aiProviderChainTimeoutMs).toBe(AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS)
  })

  test("budgets three retries per provider at 5s, 30s and 90s", () => {
    expect(AI_PROVIDER_RETRY_BACKOFF_MS).toEqual([5000, 30_000, 90_000])
    expect(AI_PROVIDER_MAX_RETRIES).toBe(3)
    // 4 attempts of 30s plus the 125s of backoff between them.
    expect(aiProviderRetryBudgetMs).toBe(
      aiProviderAttemptTimeouts.totalMs * 4 + 5000 + 30_000 + 90_000,
    )
    expect(aiProviderRetryBudgetMs).toBe(245_000)
  })
})

describe("attempt budget behaviour", () => {
  test("aborts an attempt whose stream never finishes within totalMs", async () => {
    const model = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "t1" })
            controller.enqueue({
              type: "text-delta",
              id: "t1",
              delta: "Hello",
            })
            abortSignal?.addEventListener("abort", () => {
              controller.error(abortSignal.reason)
            })
          },
        }),
      }),
    })

    const startedAt = Date.now()
    const result = streamText({
      model,
      prompt: "hi",
      maxRetries: 0,
      timeout: {
        totalMs: 150,
        stepMs: 1000,
        chunkMs: 1000,
        firstChunkMs: 1000,
      },
    })

    // Without the total budget this read would never settle. The SDK keeps the
    // text that already arrived at stream level; buffered reply callers must
    // still inspect the finish result before treating that prefix as complete.
    const text = await readText(result.textStream).catch(() => "")
    expect(text).toBe("Hello")
    expect(Date.now() - startedAt).toBeLessThan(2000)
  })

  test("does not cut a stream that answers immediately with the real budgets", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Hello" },
            { type: "text-end", id: "t1" },
            finishChunk,
          ],
        }),
      }),
    })

    const result = streamText({
      model,
      prompt: "hi",
      maxRetries: 0,
      timeout: { ...aiProviderAttemptTimeouts },
    })

    expect(await readText(result.textStream)).toBe("Hello")
  })

  test("a fresh controller per attempt lets a second attempt run after the first aborts", async () => {
    const hangingModel = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => ({
        stream: new ReadableStream({
          start(controller) {
            abortSignal?.addEventListener("abort", () => {
              controller.error(abortSignal.reason)
            })
          },
        }),
      }),
    })
    const answeringModel = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Second" },
            { type: "text-end", id: "t1" },
            finishChunk,
          ],
        }),
      }),
    })

    const firstController = new AbortController()
    const firstStartedAt = Date.now()
    const first = streamText({
      model: hangingModel,
      prompt: "hi",
      maxRetries: 0,
      timeout: { totalMs: 120 },
      abortSignal: firstController.signal,
    })
    expect(await readText(first.textStream).catch(() => "")).toBe("")
    // The first attempt was cut on its own budget, not left hanging.
    expect(Date.now() - firstStartedAt).toBeLessThan(2000)

    const secondController = new AbortController()
    const second = streamText({
      model: answeringModel,
      prompt: "hi",
      maxRetries: 0,
      timeout: { ...aiProviderAttemptTimeouts },
      abortSignal: secondController.signal,
    })
    expect(await readText(second.textStream)).toBe("Second")
    expect(secondController.signal.aborted).toBe(false)
    expect(firstController.signal).not.toBe(secondController.signal)
  })
})
