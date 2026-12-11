import en from "../../messages/en.json"
import vi from "../../messages/vi.json"
import type { Locale } from "./config"

export const messagesByLocale: Record<Locale, Record<string, unknown>> = {
  en,
  vi,
}
