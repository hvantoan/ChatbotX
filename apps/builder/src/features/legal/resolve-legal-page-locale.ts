import { resolveLocale } from "@/i18n/config"
import { getUserLocale } from "@/lib/locale"

/**
 * Locales the public legal pages ship copy for. Platform reviewers arrive
 * without a cookie while `defaultLocale` is Vietnamese, so the explicit
 * `?lang=` switch is the only way an English-speaking reviewer can read the
 * page in English.
 */
const LEGAL_PAGE_LOCALES = ["en", "vi"] as const

export type LegalPageLocale = (typeof LEGAL_PAGE_LOCALES)[number]

/** Next.js 16 hands a page its query as a promise; a repeated key arrives as an array. */
export type LegalPageProps = {
  searchParams: Promise<{ lang?: string | string[] }>
}

export const getRequestedLang = (
  value: string | string[] | undefined,
): string | undefined => (Array.isArray(value) ? value[0] : value)

const isLegalPageLocale = (value: string): value is LegalPageLocale =>
  (LEGAL_PAGE_LOCALES as readonly string[]).includes(value)

/**
 * Resolve the language a public legal page speaks. An explicit `?lang=en|vi`
 * wins over the visitor's cookie so a crawler with no cookie can pick the
 * language. Every other locale falls back to English because the non-Vietnamese
 * catalogs carry English legal copy.
 */
export async function resolveLegalPageLocale(
  lang?: string,
): Promise<LegalPageLocale> {
  const requested = lang?.trim().toLowerCase()
  if (requested && isLegalPageLocale(requested)) {
    return requested
  }
  return resolveLocale(await getUserLocale()) === "vi" ? "vi" : "en"
}
