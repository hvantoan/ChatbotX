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
    getTranslations({ locale, namespace: "privacyPage" }),
    getTenantSettings(),
  ])

  return {
    title: t("metaTitle", { brand: name }),
    description: t("metaDescription", { brand: name }),
  }
}

/**
 * Public privacy policy. Platform developer verification (Meta, Google,
 * TikTok, Zalo, LINE) fetches this without a session, so it must render for an
 * anonymous crawler — and an English-speaking reviewer must be able to pick
 * English even though the app defaults to Vietnamese.
 */
export default async function PrivacyPolicyPage({
  searchParams,
}: LegalPageProps) {
  const locale = await resolveLegalPageLocale(
    getRequestedLang((await searchParams).lang),
  )
  const [t, shellT, settings] = await Promise.all([
    getTranslations({ locale, namespace: "privacyPage" }),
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
      currentPath="/privacy"
      intro={t("intro", { brand })}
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
      <LegalSection title={t("sections.overview.title")}>
        <p>
          {t("sections.overview.p1", {
            appUrl,
            brand,
            operator: operatorName,
          })}
        </p>
        <p>{t("sections.overview.p2")}</p>
        <p>{t("sections.overview.p3")}</p>
      </LegalSection>

      <LegalSection title={t("sections.collect.title")}>
        <p>{t("sections.collect.p1")}</p>
        <p>{t("sections.collect.p2")}</p>
        <p>{t("sections.collect.p3")}</p>
        <p>{t("sections.collect.p4")}</p>
        <p>{t("sections.collect.p5")}</p>
        <p>{t("sections.collect.p6")}</p>
      </LegalSection>

      <LegalSection title={t("sections.use.title")}>
        <p>{t("sections.use.p1")}</p>
        <p>{t("sections.use.p2")}</p>
        <p>{t("sections.use.p3")}</p>
        <p>{t("sections.use.p4")}</p>
        <p>{t("sections.use.p5")}</p>
      </LegalSection>

      <LegalSection title={t("sections.google.title")}>
        <p>{t("sections.google.p1")}</p>
        <p>{t("sections.google.p2")}</p>
        <p>{t("sections.google.p3")}</p>
        <p>{t("sections.google.p4")}</p>
      </LegalSection>

      <LegalSection title={t("sections.sharing.title")}>
        <p>{t("sections.sharing.p1")}</p>
        <p>{t("sections.sharing.p2")}</p>
        <p>{t("sections.sharing.p3")}</p>
        <p>{t("sections.sharing.p4")}</p>
      </LegalSection>

      <LegalSection title={t("sections.deletion.title")}>
        <p>
          {t.rich("sections.deletion.lead", {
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
        <ul className="list-disc space-y-2 ps-5">
          {supportEmail ? (
            <li>{t("sections.deletion.itemEmail", { email: supportEmail })}</li>
          ) : (
            <li>{t("sections.deletion.itemNoEmail")}</li>
          )}
          <li>{t("sections.deletion.itemPlatform")}</li>
        </ul>
        <p>{t("sections.deletion.timing")}</p>
      </LegalSection>

      <LegalSection title={t("sections.security.title")}>
        <p>{t("sections.security.p1")}</p>
        <p>{t("sections.security.p2", { operator: operatorName })}</p>
        {supportEmail ? (
          <p>{t("sections.security.email", { email: supportEmail })}</p>
        ) : null}
      </LegalSection>
    </LegalPageShell>
  )
}
