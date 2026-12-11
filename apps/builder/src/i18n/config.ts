export const locales = ["en", "vi"] as const

export type Locale = (typeof locales)[number]
export const defaultLocale: Locale = "vi"

export const localeMeta: Record<
  Locale,
  { nativeLabel: string; dir: "ltr" | "rtl" }
> = {
  en: { nativeLabel: "English", dir: "ltr" },
  vi: { nativeLabel: "Tiếng Việt", dir: "ltr" },
}

const LOCALE_SEPARATOR = /[-_]/

export function isLocale(value: string): value is Locale {
  return (locales as readonly string[]).includes(value)
}

/**
 * Only Vietnamese and English are shipped. `vi` (and the default for an empty
 * value) stays Vietnamese; any other stored or requested language resolves to
 * English, since those users are not Vietnamese speakers.
 */
export function resolveLocale(value: string | undefined): Locale {
  if (!value) {
    return defaultLocale
  }

  const normalizedValue = value.trim()
  if (isLocale(normalizedValue)) {
    return normalizedValue
  }

  const language = normalizedValue.toLowerCase().split(LOCALE_SEPARATOR)[0]
  return language === "vi" ? "vi" : "en"
}
