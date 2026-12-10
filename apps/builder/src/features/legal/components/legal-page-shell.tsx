import Link from "next/link"
import type { ReactNode } from "react"
import { type Locale, localeMeta } from "@/i18n/config"

/** Link treatment shared by the prose in both legal pages. */
export const LEGAL_LINK_CLASS =
  "underline underline-offset-4 hover:text-primary"

/** The two languages the public legal pages ship their own copy for. */
const LANGUAGE_LINKS = ["vi", "en"] as const

/** Labels resolved by the page, so the frame itself stays a plain component. */
export type LegalPageLabels = {
  languageSwitcher: string
  operatedBy: string
  footerNavLabel: string
  footerTerms: string
  footerPrivacy: string
  footerDeleteAccount: string
}

type LegalPageShellProps = {
  /** Locale the page speaks, so the language switch reflects an explicit `?lang=`. */
  locale: Locale
  currentPath: "/terms" | "/privacy"
  brand: string
  title: string
  intro: string
  lastUpdated: string
  labels: LegalPageLabels
  children: ReactNode
}

/**
 * Page frame shared by `/terms` and `/privacy`: brand, language switch,
 * last-updated line, the operator, and cross-links between the legal pages.
 * Kept separate so both pages stay a plain list of sections.
 */
export function LegalPageShell({
  locale,
  currentPath,
  brand,
  title,
  intro,
  lastUpdated,
  labels,
  children,
}: LegalPageShellProps) {
  const languageQuery = `lang=${locale}`

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-8 px-6 py-12">
      <header className="space-y-3 border-b pb-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link className="font-semibold text-sm tracking-tight" href="/">
            {brand}
          </Link>
          <nav
            aria-label={labels.languageSwitcher}
            className="flex items-center gap-3 text-xs"
          >
            {LANGUAGE_LINKS.map((link) => {
              const isActive = locale === link
              return (
                <Link
                  aria-current={isActive ? "page" : undefined}
                  className={
                    isActive
                      ? "font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }
                  href={`${currentPath}?lang=${link}`}
                  hrefLang={link}
                  key={link}
                >
                  {localeMeta[link].nativeLabel}
                </Link>
              )
            })}
          </nav>
        </div>
        <h1 className="font-semibold text-3xl">{title}</h1>
        <p className="text-muted-foreground">{intro}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
          <span>{lastUpdated}</span>
          <span>{labels.operatedBy}</span>
        </div>
      </header>

      <div className="space-y-6">{children}</div>

      <footer className="mt-auto border-t pt-6">
        <nav
          aria-label={labels.footerNavLabel}
          className="flex flex-wrap gap-x-4 gap-y-2 text-muted-foreground text-sm"
        >
          <Link
            className="hover:text-foreground"
            href={`/terms?${languageQuery}`}
          >
            {labels.footerTerms}
          </Link>
          <Link
            className="hover:text-foreground"
            href={`/privacy?${languageQuery}`}
          >
            {labels.footerPrivacy}
          </Link>
          <Link className="hover:text-foreground" href="/delete-account">
            {labels.footerDeleteAccount}
          </Link>
        </nav>
      </footer>
    </main>
  )
}

export function LegalSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <section className="space-y-2">
      <h2 className="font-semibold text-lg">{title}</h2>
      {children}
    </section>
  )
}
