import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isCloud: vi.fn(),
  isEnterprise: vi.fn(),
}))

vi.mock("../src/keys", () => ({
  isCloud: mocks.isCloud,
  isEnterprise: mocks.isEnterprise,
}))

describe("enterprise entitlements", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(false)
    // No license key exists any more: the edition alone decides. Guard that
    // nothing in the environment reintroduces a license gate behind our back.
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("LICENSE_")) {
        delete process.env[name]
      }
    }
  })

  test("disables enterprise features on community", async () => {
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    await expect(hasEnterpriseFeatures()).resolves.toBe(false)
  })

  test("enables enterprise features on enterprise without a license", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    expect(Object.keys(process.env).some((n) => n.startsWith("LICENSE_"))).toBe(
      false,
    )
    await expect(hasEnterpriseFeatures()).resolves.toBe(true)
  })

  test("enables enterprise features on cloud without a license", async () => {
    mocks.isCloud.mockReturnValue(true)
    const { hasEnterpriseFeatures } = await import("../src/user/entitlements")

    expect(Object.keys(process.env).some((n) => n.startsWith("LICENSE_"))).toBe(
      false,
    )
    await expect(hasEnterpriseFeatures()).resolves.toBe(true)
  })
})

describe("assertEnterpriseFeatures", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloud.mockReturnValue(false)
    mocks.isEnterprise.mockReturnValue(false)
  })

  test("throws enterpriseFeatureRequired (403) on community", async () => {
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).rejects.toMatchObject({
      code: "enterpriseFeatureRequired",
      httpStatusCode: 403,
      message: "This feature requires an enterprise license",
    })
  })

  test("resolves on enterprise", async () => {
    mocks.isEnterprise.mockReturnValue(true)
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).resolves.toBeUndefined()
  })

  test("resolves on cloud", async () => {
    mocks.isCloud.mockReturnValue(true)
    const { assertEnterpriseFeatures } = await import(
      "../src/user/entitlements"
    )

    await expect(assertEnterpriseFeatures()).resolves.toBeUndefined()
  })
})
