import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { integrationContextEnv } from "../keys"

/**
 * `docker-compose.prod.yml` renders `${NEXT_PUBLIC_STORAGE_URL:-}` as an empty
 * string when the operator leaves the variable unset. The schema must treat
 * that blank as absent so `z.url().optional()` does not fail at boot.
 */
const MANAGED_KEYS = [
  "SKIP_ENV_CHECK",
  "NEXT_PUBLIC_BUILDER_URL",
  "NEXT_PUBLIC_EDITION",
  "NEXT_PUBLIC_STORAGE_URL",
  "FORCE_PUBLIC_HTTPS",
  "REALTIME_BROADCAST_SECRET",
  "REDIS_URL",
  "REDIS_REALTIME_URL",
] as const

const originalEnv = new Map<string, string | undefined>()

beforeEach(() => {
  originalEnv.clear()
  for (const key of MANAGED_KEYS) {
    originalEnv.set(key, process.env[key])
  }

  delete process.env.SKIP_ENV_CHECK
  process.env.NEXT_PUBLIC_BUILDER_URL = "https://chatbot.example.com"
  process.env.REALTIME_BROADCAST_SECRET = "test-broadcast-secret-32-bytes-ok"
  process.env.REDIS_URL = "redis://redis:6379"
  delete process.env.NEXT_PUBLIC_STORAGE_URL
  delete process.env.REDIS_REALTIME_URL
})

afterEach(() => {
  for (const key of MANAGED_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  originalEnv.clear()
})

describe("integrationContextEnv", () => {
  test("treats blank optional URLs as undefined", () => {
    process.env.NEXT_PUBLIC_STORAGE_URL = ""
    process.env.REDIS_REALTIME_URL = ""

    const env = integrationContextEnv()

    expect(env.NEXT_PUBLIC_STORAGE_URL).toBeUndefined()
    expect(env.REDIS_REALTIME_URL).toBeUndefined()
  })

  test("keeps a configured public storage URL", () => {
    process.env.NEXT_PUBLIC_STORAGE_URL = "https://rustfs.example.com/chatbotx"
    process.env.REDIS_REALTIME_URL = "redis://realtime:6379"

    const env = integrationContextEnv()

    expect(env.NEXT_PUBLIC_STORAGE_URL).toBe(
      "https://rustfs.example.com/chatbotx",
    )
    expect(env.REDIS_REALTIME_URL).toBe("redis://realtime:6379")
  })

  test("still rejects a malformed URL", () => {
    process.env.NEXT_PUBLIC_STORAGE_URL = "not-a-url"

    expect(() => integrationContextEnv()).toThrow()
  })

  test("still requires the mandatory Redis URL", () => {
    delete process.env.REDIS_URL

    expect(() => integrationContextEnv()).toThrow()
  })
})
