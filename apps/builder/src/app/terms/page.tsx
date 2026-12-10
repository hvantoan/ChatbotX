import type { Metadata } from "next"
import Link from "next/link"
import { getTranslations } from "next-intl/server"
import {
  LEGAL_LINK_CLASS,
  LegalPageShell,
  LegalSection,
} from "@/features/legal/components/legal-page-shell"
import {
  getRequestedLang,
  type LegalPageProps,
  resolveLegalPageLocale,
} from "@/features/legal/resolve-legal-page-locale"
import { getTenantSettings } from "@/features/tenant/utils"

// The brand, operator and contact are resolved per request from tenant and env
// settings, so this page must never be cached as static HTML.
export const dynamic = "force-dynamic"

export async function generateMetadata({
  searchParams,
}: LegalPageProps): Promise<Metadata> {
  const locale = await resolveLegalPageLocale(
    getRequestedLang((await searchParams).lang),
  )
  const [t, { name }] = await Promise.all([
    getTranslations({ locale, namespace: "termsPage" }),
    getTenantSettings(),
  ])

  return {
    title: t("metaTitle", { brand: name }),
    description: t("metaDescription", { brand: name }),
  }
}

/**
 * Public terms of service. Registered as the terms-of-service URL of the
 * developer apps (Meta, Google, TikTok, Zalo, LINE), so it has to render for an
 * anonymous crawler, in English or Vietnamese, without a session.
 */
export default async function TermsOfServicePage({
  searchParams,
}: LegalPageProps) {
  const locale = await resolveLegalPageLocale(
    getRequestedLang((await searchParams).lang),
  )
  const [t, shellT, settings] = await Promise.all([
    getTranslations({ locale, namespace: "termsPage" }),
    getTranslations({ locale, namespace: "legalPages" }),
    getTenantSettings(),
  ])
  const {
    appUrl,
    name: brand,
    operatorName,
    policyUrl,
    supportEmail,
    termsOfServiceUrl,
  } = settings

  return (
    <LegalPageShell
      appUrl={appUrl}
      brand={brand}
      currentPath="/terms"
      intro={t("intro", { brand, operator: operatorName })}
      labels={{
        footerDeleteAccount: shellT("footerDeleteAccount"),
        footerNavLabel: shellT("footerNavLabel"),
        footerPrivacy: shellT("footerPrivacy"),
        footerTerms: shellT("footerTerms"),
        languageSwitcher: shellT("languageSwitcherLabel"),
        operatedBy: shellT("operatedBy", { operator: operatorName }),
      }}
      lastUpdated={t("lastUpdated")}
      locale={locale}
      policyUrl={policyUrl}
      termsOfServiceUrl={termsOfServiceUrl}
      title={t("title")}
    >
      <LegalSection title={t("sections.acceptance.title")}>
        <p>{t("sections.acceptance.p1")}</p>
        <p>{t("sections.acceptance.p2")}</p>
        <p>{t("sections.acceptance.p3")}</p>
      </LegalSection>

      <LegalSection title={t("sections.accounts.title")}>
        <p>{t("sections.accounts.p1")}</p>
        <p>{t("sections.accounts.p2")}</p>
        <p>{t("sections.accounts.p3")}</p>
      </LegalSection>

      <LegalSection title={t("sections.acceptable.title")}>
        <p>{t("sections.acceptable.p1")}</p>
        <p>{t("sections.acceptable.p2")}</p>
        <p>{t("sections.acceptable.p3")}</p>
        <p>{t("sections.acceptable.p4")}</p>
      </LegalSection>

      <LegalSection title={t("sections.integrations.title")}>
        <p>{t("sections.integrations.p1")}</p>
        <p>{t("sections.integrations.p2")}</p>
        <p>{t("sections.integrations.p3")}</p>
      </LegalSection>

      <LegalSection title={t("sections.ip.title")}>
        <p>{t("sections.ip.p1")}</p>
        <p>{t("sections.ip.p2")}</p>
        <p>{t("sections.ip.p3")}</p>
      </LegalSection>

      <LegalSection title={t("sections.termination.title")}>
        <p>{t("sections.termination.p1")}</p>
        <p>{t("sections.termination.p2")}</p>
        <p>{t("sections.termination.p3")}</p>
        <p>
          {t.rich("sections.termination.links", {
            form: (chunks) => (
              <Link className={LEGAL_LINK_CLASS} href="/account/delete">
                {chunks}
              </Link>
            ),
            guide: (chunks) => (
              <Link className={LEGAL_LINK_CLASS} href="/delete-account">
                {chunks}
              </Link>
            ),
          })}
        </p>
      </LegalSection>

      <LegalSection title={t("sections.limits.title")}>
        <p>{t("sections.limits.p1")}</p>
        <p>{t("sections.limits.p2")}</p>
        <p>{t("sections.limits.p3")}</p>
        <p>{t("sections.limits.p4")}</p>
        <p>{t("sections.limits.p5", { operator: operatorName })}</p>
        {supportEmail ? (
          <p>{t("sections.limits.email", { email: supportEmail })}</p>
        ) : null}
      </LegalSection>
    </LegalPageShell>
  )
}
