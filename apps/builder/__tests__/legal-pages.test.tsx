// @vitest-environment node

import type { ReactElement, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { Locale } from "@/i18n/config"

const mocks = vi.hoisted(() => ({
  getTenantSettings: vi.fn(),
  getUserLocale: vi.fn(),
}))

// Resolve the real catalogs, so the tests fail on a missing key instead of
// rendering the message key into the page.
vi.mock("next-intl/server", () => ({
  getTranslations: async (
    input: string | { locale?: Locale; namespace?: string },
  ) => {
    const { createTranslator } = await import("next-intl")
    const { messagesByLocale } = await import("@/i18n/messages")
    const options = typeof input === "string" ? { namespace: input } : input
    const locale = options.locale ?? "en"
    const translator = createTranslator({
      locale,
      messages: messagesByLocale[locale],
    })
    // `getTranslations({ namespace })` returns a translator already scoped to
    // that namespace, which `createTranslator` does not do itself.
    const scope = (key: string) =>
      options.namespace ? `${options.namespace}.${key}` : key
    const translate = translator as unknown as {
      (key: string, values?: Record<string, unknown>): string
      rich: (key: string, values?: Record<string, unknown>) => ReactNode
    }
    return Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        translate(scope(key), values),
      {
        rich: (key: string, values?: Record<string, unknown>) =>
          translate.rich(scope(key), values),
      },
    )
  },
}))

vi.mock("@/features/tenant/utils", () => ({
  getTenantSettings: mocks.getTenantSettings,
}))

vi.mock("@/lib/locale", () => ({
  getUserLocale: mocks.getUserLocale,
}))

const { default: PrivacyPolicyPage, generateMetadata: privacyMetadata } =
  await import("../src/app/privacy/page")
const { default: TermsOfServicePage, generateMetadata: termsMetadata } =
  await import("../src/app/terms/page")

const settings = {
  appUrl: "https://chat.example.com",
  name: "Acme Chat",
  operatorName: "Acme Ltd",
  supportEmail: "privacy@acme.test" as string | null,
}

type Page = (props: {
  searchParams: Promise<{ lang?: string }>
}) => Promise<ReactElement | null>

const render = async (page: unknown, lang?: string) => {
  const element = await (page as Page)({
    searchParams: Promise.resolve(lang ? { lang } : {}),
  })
  return element ? renderToStaticMarkup(element) : ""
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getUserLocale.mockResolvedValue("vi")
  mocks.getTenantSettings.mockResolvedValue({ ...settings })
})

describe("/privacy", () => {
  test("renders in English when the reviewer passes ?lang=en", async () => {
    const html = await render(PrivacyPolicyPage, "en")

    expect(html).toContain("Privacy Policy")
    expect(html).toContain("Acme Chat")
    expect(html).toContain("Acme Ltd")
    expect(html).toContain("https://chat.example.com")
  })

  test("carries the Google Limited Use disclosure Meta and Google review for", async () => {
    const html = await render(PrivacyPolicyPage, "en")

    expect(html).toContain("Google API Services User Data Policy")
    expect(html).toContain("Limited Use")
  })

  test("links the deletion guide and the deletion screen", async () => {
    const html = await render(PrivacyPolicyPage, "en")

    expect(html).toContain('href="/delete-account"')
    expect(html).toContain('href="/account/delete"')
    expect(html).toContain('href="/terms?lang=en"')
  })

  test("shows the configured support email as a deletion channel", async () => {
    const html = await render(PrivacyPolicyPage, "en")

    expect(html).toContain("privacy@acme.test")
  })

  test("drops the email channel cleanly when no support email is configured", async () => {
    mocks.getTenantSettings.mockResolvedValue({
      ...settings,
      supportEmail: null,
    })

    const html = await render(PrivacyPolicyPage, "en")

    expect(html).not.toContain("Email:")
    expect(html).toContain("contact the operator named at the top of this page")
  })

  test("falls back to the Vietnamese app locale without a ?lang= switch", async () => {
    const html = await render(PrivacyPolicyPage)

    expect(html).toContain("Chính sách bảo mật")
    expect(html).toContain("Điều khoản dịch vụ")
  })

  test("switches to Vietnamese on an explicit ?lang=vi", async () => {
    mocks.getUserLocale.mockResolvedValue("en")

    const html = await render(PrivacyPolicyPage, "vi")

    expect(html).toContain("Chính sách bảo mật")
    expect(html).toContain("Chúng tôi không bán dữ liệu cá nhân")
    expect(html).not.toContain(">Privacy Policy<")
  })

  test("metadata is localized and names the brand", async () => {
    const en = await privacyMetadata({
      searchParams: Promise.resolve({ lang: "en" }),
    })
    const vi = await privacyMetadata({
      searchParams: Promise.resolve({ lang: "vi" }),
    })

    expect(en.title).toBe("Privacy Policy — Acme Chat")
    expect(vi.title).toBe("Chính sách bảo mật — Acme Chat")
  })
})

describe("/terms", () => {
  test("renders the terms in English with both cross-links", async () => {
    const html = await render(TermsOfServicePage, "en")

    expect(html).toContain("Terms of Service")
    expect(html).toContain("Acme Ltd")
    expect(html).toContain('href="/privacy?lang=en"')
    expect(html).toContain('href="/delete-account"')
    expect(html).toContain('href="/account/delete"')
  })

  test("renders the Vietnamese copy on an explicit ?lang=vi", async () => {
    const html = await render(TermsOfServicePage, "vi")

    expect(html).toContain("Điều khoản dịch vụ")
    expect(html).toContain('href="/privacy?lang=vi"')
  })

  test("links the deletion pages from the termination section", async () => {
    const html = await render(TermsOfServicePage, "en")

    expect(html).toContain("Start at the")
  })

  test("metadata is localized and names the brand", async () => {
    const en = await termsMetadata({
      searchParams: Promise.resolve({ lang: "en" }),
    })

    expect(en.title).toBe("Terms of Service — Acme Chat")
  })
})
