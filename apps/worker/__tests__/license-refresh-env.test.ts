// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest"

const ORIGINAL_ENABLED = process.env.LICENSE_REFRESH_ENABLED
const ORIGINAL_URL = process.env.LICENSE_REFRESH_URL
const ORIGINAL_SKIP_ENV_CHECK = process.env.SKIP_ENV_CHECK

function restoreEnvVariable(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

async function importEnvWith({
  enabled,
  url,
}: {
  enabled: string | undefined
  url: string | undefined
}) {
  vi.resetModules()
  delete process.env.SKIP_ENV_CHECK
  restoreEnvVariable("LICENSE_REFRESH_ENABLED", enabled)
  restoreEnvVariable("LICENSE_REFRESH_URL", url)
  return await import("../src/env")
}

afterEach(() => {
  restoreEnvVariable("LICENSE_REFRESH_ENABLED", ORIGINAL_ENABLED)
  restoreEnvVariable("LICENSE_REFRESH_URL", ORIGINAL_URL)
  restoreEnvVariable("SKIP_ENV_CHECK", ORIGINAL_SKIP_ENV_CHECK)
  vi.resetModules()
})

describe("license renewal env", () => {
  test("treats blank renewal settings as unset", async () => {
    const { env } = await importEnvWith({ enabled: "", url: "" })

    expect(env.LICENSE_REFRESH_ENABLED).toBe(false)
    expect(env.LICENSE_REFRESH_URL).toBeUndefined()
  })

  test("keeps explicit renewal settings", async () => {
    const { env } = await importEnvWith({
      enabled: "true",
      url: "https://licenses.example.com/refresh",
    })

    expect(env.LICENSE_REFRESH_ENABLED).toBe(true)
    expect(env.LICENSE_REFRESH_URL).toBe("https://licenses.example.com/refresh")
  })
})
