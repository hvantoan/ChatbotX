import type { AIAgentProviderModels } from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  AI_PROVIDER_FAILURE_WINDOW_MS,
  AI_PROVIDER_TEMPORARY_EXCLUSION_MS,
  type AiProviderHealthRecord,
  classifyProviderHealthFailure,
  isProviderHealthRecordExcluded,
  nextProviderHealthRecord,
  pickUsableProviders,
  providerHealthKeyFromModel,
  providerHealthRecordTtlSeconds,
  summarizeProviderHealth,
} from "../rules"

const NOW = 1_700_000_000_000

const openai = (model: string) => ({ provider: "openai" as const, model })
const gemini = (model: string) => ({ provider: "gemini" as const, model })

function requireRecord(
  record: AiProviderHealthRecord | null,
): AiProviderHealthRecord {
  if (!record) {
    throw new Error("expected a health record")
  }
  return record
}

function afterFailures(count: number, reason = "http_500", start = NOW) {
  let record: AiProviderHealthRecord | null = null
  for (let index = 0; index < count; index += 1) {
    record = nextProviderHealthRecord(record, reason, start + index * 1000)
  }
  return requireRecord(record)
}

describe("classifyProviderHealthFailure", () => {
  test("a rejected key is permanent", () => {
    expect(classifyProviderHealthFailure("invalid_api_key")).toBe("invalidKey")
  })

  test.each([
    "http_500",
    "http_503",
    "http_429",
    "http_408",
    "transport_timeout",
    "attempt_timeout",
    "unknown_failure",
    "retryable_http_503",
  ])("%s is a temporary failure", (reason) => {
    expect(classifyProviderHealthFailure(reason)).toBe("temporary")
  })

  test.each([
    "context_length",
    "http_404",
    "http_422",
    "empty_completion",
    "tool_activity_without_text",
  ])("%s says nothing about provider health", (reason) => {
    expect(classifyProviderHealthFailure(reason)).toBeNull()
  })
})

describe("nextProviderHealthRecord", () => {
  test("one rejected key excludes the provider immediately", () => {
    const record = nextProviderHealthRecord(null, "invalid_api_key", NOW)

    expect(record).toMatchObject({
      kind: "invalidKey",
      reason: "invalid_api_key",
      failures: 3,
    })
    expect(isProviderHealthRecordExcluded(requireRecord(record), NOW)).toBe(
      true,
    )
  })

  test("a rejected key never recovers by time", () => {
    const record = requireRecord(
      nextProviderHealthRecord(null, "invalid_api_key", NOW),
    )

    expect(
      isProviderHealthRecordExcluded(
        record,
        NOW + AI_PROVIDER_TEMPORARY_EXCLUSION_MS * 1000,
      ),
    ).toBe(true)
  })

  test("a transient failure does not downgrade a rejected key", () => {
    const rejected = requireRecord(
      nextProviderHealthRecord(null, "invalid_api_key", NOW),
    )
    const next = nextProviderHealthRecord(rejected, "http_503", NOW + 60_000)

    expect(next).toBe(rejected)
    expect(next).toMatchObject({ kind: "invalidKey", since: NOW })
  })

  test("two temporary failures in the window are not enough", () => {
    const record = afterFailures(2)

    expect(record.failures).toBe(2)
    expect(isProviderHealthRecordExcluded(record, NOW + 2000)).toBe(false)
  })

  test("the third failure in 15 minutes excludes the provider for 10 minutes", () => {
    const record = afterFailures(3)

    expect(record.failures).toBe(3)
    expect(isProviderHealthRecordExcluded(record, NOW + 2000)).toBe(true)
    expect(
      isProviderHealthRecordExcluded(
        record,
        NOW + 2000 + AI_PROVIDER_TEMPORARY_EXCLUSION_MS - 1,
      ),
    ).toBe(true)
  })

  test("after the 10-minute exclusion the provider is tried again", () => {
    const record = afterFailures(3)

    expect(
      isProviderHealthRecordExcluded(
        record,
        NOW + 2000 + AI_PROVIDER_TEMPORARY_EXCLUSION_MS,
      ),
    ).toBe(false)
  })

  test("a failure after the exclusion restarts the count at one", () => {
    const excluded = afterFailures(3)
    const retriedAt = NOW + AI_PROVIDER_TEMPORARY_EXCLUSION_MS + 60_000
    const next = requireRecord(
      nextProviderHealthRecord(excluded, "http_502", retriedAt),
    )

    expect(next).toMatchObject({ failures: 1, since: retriedAt })
    expect(isProviderHealthRecordExcluded(next, retriedAt)).toBe(false)
  })

  test("failures spread wider than 15 minutes restart the count", () => {
    const first = requireRecord(nextProviderHealthRecord(null, "http_500", NOW))
    const late = nextProviderHealthRecord(
      first,
      "http_500",
      NOW + AI_PROVIDER_FAILURE_WINDOW_MS + 1,
    )

    expect(late).toMatchObject({ failures: 1 })
  })

  test("an unrelated error leaves the state untouched", () => {
    expect(
      nextProviderHealthRecord(afterFailures(2), "context_length", NOW),
    ).toBeNull()
  })
})

describe("providerHealthRecordTtlSeconds", () => {
  test("a rejected key is stored without an expiry", () => {
    expect(
      providerHealthRecordTtlSeconds(
        requireRecord(nextProviderHealthRecord(null, "invalid_api_key", NOW)),
      ),
    ).toBeUndefined()
  })

  test("a counting record lives for the 15-minute window", () => {
    expect(providerHealthRecordTtlSeconds(afterFailures(1))).toBe(900)
  })

  test("an excluded record expires with the 10-minute exclusion", () => {
    expect(providerHealthRecordTtlSeconds(afterFailures(3))).toBe(600)
  })
})

describe("providerHealthKeyFromModel", () => {
  test("a built-in provider is keyed by its name", () => {
    expect(providerHealthKeyFromModel(openai("gpt-5"))).toBe("openai")
  })

  test("each OpenAI-compatible connection is its own provider", () => {
    expect(
      providerHealthKeyFromModel({
        kind: "openaiCompatible",
        integrationId: "int-1",
        model: "llama",
      }),
    ).toBe("openaiCompatible:int-1")
  })
})

describe("pickUsableProviders", () => {
  const providers: AIAgentProviderModels = [
    openai("gpt-5"),
    gemini("gemini-2.5-pro"),
  ]

  test("every healthy provider is kept in configured order", () => {
    expect(pickUsableProviders(providers, {}, NOW)).toEqual(providers)
  })

  test("an excluded provider is dropped", () => {
    const records = {
      openai: nextProviderHealthRecord(null, "invalid_api_key", NOW),
    }

    expect(pickUsableProviders(providers, records, NOW)).toEqual([
      gemini("gemini-2.5-pro"),
    ])
  })

  test("a temporarily excluded provider comes back after 10 minutes", () => {
    const records = { openai: afterFailures(3) }

    expect(pickUsableProviders(providers, records, NOW + 2000)).toEqual([
      gemini("gemini-2.5-pro"),
    ])
    expect(
      pickUsableProviders(
        providers,
        records,
        NOW + 2000 + AI_PROVIDER_TEMPORARY_EXCLUSION_MS,
      ),
    ).toEqual(providers)
  })

  test("when every provider is excluded the first configured one is still tried", () => {
    const records = {
      openai: nextProviderHealthRecord(null, "invalid_api_key", NOW),
      gemini: nextProviderHealthRecord(null, "invalid_api_key", NOW),
    }

    expect(pickUsableProviders(providers, records, NOW)).toEqual([
      openai("gpt-5"),
    ])
  })

  test("an empty list stays empty", () => {
    expect(pickUsableProviders([], {}, NOW)).toEqual([])
  })
})

describe("summarizeProviderHealth", () => {
  test("no configured provider means no warning", () => {
    expect(summarizeProviderHealth([])).toEqual({
      total: 0,
      usableCount: 0,
      warning: false,
    })
  })

  test("a single usable provider warns about the missing backup", () => {
    expect(summarizeProviderHealth([true])).toEqual({
      total: 1,
      usableCount: 1,
      warning: true,
    })
  })

  test("one usable provider out of three still warns", () => {
    expect(summarizeProviderHealth([true, false, false])).toEqual({
      total: 3,
      usableCount: 1,
      warning: true,
    })
  })

  test("two usable providers hide the banner", () => {
    expect(summarizeProviderHealth([true, true, false])).toEqual({
      total: 3,
      usableCount: 2,
      warning: false,
    })
  })
})
