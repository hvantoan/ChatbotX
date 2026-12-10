import { beforeEach, describe, expect, test, vi } from "vitest"

const BUILDER_URL = "https://app.chatbotx.io"
const CUSTOM_DOMAIN = "chat.customer.com"

const mocks = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_BUILDER_URL: "https://app.chatbotx.io",
    NEXT_PUBLIC_STORAGE_URL: undefined as string | undefined,
    FORCE_PUBLIC_HTTPS: false,
    REALTIME_BROADCAST_SECRET: "secret",
    PLATFORM_PRIVACY_POLICY_URL: undefined as string | undefined,
    PLATFORM_TERMS_OF_SERVICE_URL: undefined as string | undefined,
    PLATFORM_OPERATOR_NAME: undefined as string | undefined,
    PLATFORM_SUPPORT_EMAIL: undefined as string | undefined,
    PLATFORM_ADMIN_EMAIL: undefined as string | undefined,
  },
  findActiveByDomain: vi.fn(),
  findActiveByTenantId: vi.fn(),
  findTenantById: vi.fn(),
  findWorkspaceById: vi.fn(),
  hasEnterpriseFeatures: vi.fn(),
  listByTenant: vi.fn(),
}))

vi.mock("../src/integration-context/keys", () => ({
  integrationContextEnv: () => mocks.env,
}))

vi.mock("../src/enterprise/custom-domain/service", () => ({
  customDomainService: {
    findActiveByDomain: mocks.findActiveByDomain,
    findActiveByTenantId: mocks.findActiveByTenantId,
  },
}))

vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById: mocks.findTenantById },
}))

vi.mock("../src/enterprise/tenant-help-item/service", () => ({
  tenantHelpItemService: { listByTenant: mocks.listByTenant },
}))

vi.mock("../src/user/entitlements", () => ({
  hasEnterpriseFeatures: mocks.hasEnterpriseFeatures,
}))

vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspaceById },
}))

const { resolveTenantSettingsByDomain } = await import(
  "../src/platform/settings"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.env.NEXT_PUBLIC_BUILDER_URL = BUILDER_URL
  mocks.env.NEXT_PUBLIC_STORAGE_URL = undefined
  mocks.env.FORCE_PUBLIC_HTTPS = false
  mocks.env.PLATFORM_PRIVACY_POLICY_URL = undefined
  mocks.env.PLATFORM_TERMS_OF_SERVICE_URL = undefined
  mocks.env.PLATFORM_OPERATOR_NAME = undefined
  mocks.env.PLATFORM_SUPPORT_EMAIL = undefined
  mocks.env.PLATFORM_ADMIN_EMAIL = undefined
  mocks.listByTenant.mockResolvedValue([])
})

describe("built-in legal pages", () => {
  test("an unconfigured deployment links its own /privacy and /terms pages", async () => {
    // The sign-in notice used to be hidden when neither URL was set; now the
    // builder serves both pages, so the notice always has somewhere to point.
    const settings = await resolveTenantSettingsByDomain(null)

    expect(settings.policyUrl).toBe(`${BUILDER_URL}/privacy`)
    expect(settings.termsOfServiceUrl).toBe(`${BUILDER_URL}/terms`)
  })

  test("an explicit env override replaces only the URL it targets", async () => {
    mocks.env.PLATFORM_PRIVACY_POLICY_URL = "https://legal.example.com/privacy"

    const settings = await resolveTenantSettingsByDomain(null)

    expect(settings.policyUrl).toBe("https://legal.example.com/privacy")
    expect(settings.termsOfServiceUrl).toBe(`${BUILDER_URL}/terms`)
  })

  test("a blank env override falls back to the built-in page", async () => {
    mocks.env.PLATFORM_PRIVACY_POLICY_URL = "   "

    const settings = await resolveTenantSettingsByDomain(null)

    expect(settings.policyUrl).toBe(`${BUILDER_URL}/privacy`)
  })

  test("the operator name defaults to the brand", async () => {
    const settings = await resolveTenantSettingsByDomain(null)

    expect(settings.name).toBe("InboxOS")
    expect(settings.operatorName).toBe("InboxOS")
  })

  test("PLATFORM_OPERATOR_NAME wins over the brand, ignoring padding", async () => {
    mocks.env.PLATFORM_OPERATOR_NAME = "  Example Ltd.  "

    const settings = await resolveTenantSettingsByDomain(null)

    expect(settings.operatorName).toBe("Example Ltd.")
    expect(settings.name).toBe("InboxOS")
  })

  test("the support email prefers the dedicated variable, then the admin address", async () => {
    expect((await resolveTenantSettingsByDomain(null)).supportEmail).toBeNull()

    mocks.env.PLATFORM_ADMIN_EMAIL = "admin@example.com"
    expect((await resolveTenantSettingsByDomain(null)).supportEmail).toBe(
      "admin@example.com",
    )

    mocks.env.PLATFORM_SUPPORT_EMAIL = "privacy@example.com"
    expect((await resolveTenantSettingsByDomain(null)).supportEmail).toBe(
      "privacy@example.com",
    )
  })
})

describe("legal pages on a white-label domain", () => {
  beforeEach(() => {
    mocks.hasEnterpriseFeatures.mockResolvedValue(true)
    mocks.findActiveByDomain.mockResolvedValue({
      domain: CUSTOM_DOMAIN,
      tenantId: "tenant-1",
    })
    mocks.findTenantById.mockResolvedValue({
      id: "tenant-1",
      status: "active",
      brandName: "Reseller Inc",
    })
  })

  test("the built-in pages re-anchor to the branded domain", async () => {
    // The builder serves /privacy and /terms on whichever host it runs on, so a
    // visitor on the branded domain must not be sent to the platform origin.
    const settings = await resolveTenantSettingsByDomain(CUSTOM_DOMAIN)

    expect(settings.policyUrl).toBe(`https://${CUSTOM_DOMAIN}/privacy`)
    expect(settings.termsOfServiceUrl).toBe(`https://${CUSTOM_DOMAIN}/terms`)
  })

  test("an external env override still wins over the branded default", async () => {
    mocks.env.PLATFORM_TERMS_OF_SERVICE_URL = "https://legal.example.com/terms"

    const settings = await resolveTenantSettingsByDomain(CUSTOM_DOMAIN)

    expect(settings.termsOfServiceUrl).toBe("https://legal.example.com/terms")
    expect(settings.policyUrl).toBe(`https://${CUSTOM_DOMAIN}/privacy`)
  })

  test("the tenant's own URLs win over the branded default", async () => {
    mocks.findTenantById.mockResolvedValue({
      id: "tenant-1",
      status: "active",
      brandName: "Reseller Inc",
      policyUrl: "https://reseller.example.com/privacy",
      termsOfServiceUrl: "https://reseller.example.com/terms",
    })

    const settings = await resolveTenantSettingsByDomain(CUSTOM_DOMAIN)

    expect(settings.policyUrl).toBe("https://reseller.example.com/privacy")
    expect(settings.termsOfServiceUrl).toBe(
      "https://reseller.example.com/terms",
    )
  })

  test("blank tenant legal URLs fall back instead of hiding the links", async () => {
    mocks.findTenantById.mockResolvedValue({
      id: "tenant-1",
      status: "active",
      brandName: "Reseller Inc",
      policyUrl: "",
      termsOfServiceUrl: "   ",
    })

    const settings = await resolveTenantSettingsByDomain(CUSTOM_DOMAIN)

    expect(settings.policyUrl).toBe(`https://${CUSTOM_DOMAIN}/privacy`)
    expect(settings.termsOfServiceUrl).toBe(`https://${CUSTOM_DOMAIN}/terms`)
  })

  test("the operator name follows the tenant brand", async () => {
    const settings = await resolveTenantSettingsByDomain(CUSTOM_DOMAIN)

    expect(settings.name).toBe("Reseller Inc")
    expect(settings.operatorName).toBe("Reseller Inc")
  })
})
