// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const envMock: { APP_VERSION?: string; APP_COMMIT?: string } = {}
vi.mock("@/env", () => ({ env: envMock }))

describe("getAppVersion", () => {
  beforeEach(() => {
    envMock.APP_VERSION = undefined
    envMock.APP_COMMIT = undefined
  })

  test("reports the stamped version and commit", async () => {
    envMock.APP_VERSION = "2.5.1"
    envMock.APP_COMMIT = "309b806"
    const { getAppVersion } = await import("@/lib/app-version")

    expect(getAppVersion()).toEqual({ version: "2.5.1", commit: "309b806" })
  })

  test("falls back to dev with no commit when the image is not stamped", async () => {
    const { getAppVersion } = await import("@/lib/app-version")

    expect(getAppVersion()).toEqual({ version: "dev", commit: null })
  })
})

describe("GET /api/health", () => {
  beforeEach(() => {
    envMock.APP_VERSION = "2.5.0+b1aeb2a"
    envMock.APP_COMMIT = "b1aeb2a"
  })

  test("returns the build version next to the health status", async () => {
    const { GET } = await import("@/app/api/health/route")

    const body = await GET().json()

    expect(body).toMatchObject({
      status: "healthy",
      service: "builder",
      version: "2.5.0+b1aeb2a",
      commit: "b1aeb2a",
    })
  })
})
