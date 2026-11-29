import type { ComponentType } from "react"

/** One AI provider row in Settings → AI Providers. */
export type AIProviderSettingsEntry = {
  /** Kebab-case route segment under `settings/ai-providers/`. */
  slug: string
  /** `next-intl` message key for the row title (must already exist). */
  titleKey: string
  icon: ComponentType<{ size?: number | string }>
}
