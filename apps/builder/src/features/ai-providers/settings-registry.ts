import { BotIcon } from "lucide-react"
import type { AIProviderSettingsEntry } from "./lib/settings-types"

/**
 * The AI providers that own a settings panel under Settings → AI Providers.
 * Mirrors `INTEGRATION_SETTINGS_REGISTRY`: `slug` is both the route segment
 * (`settings/ai-providers/<slug>`) and the accordion's active-segment key, and
 * `titleKey` must already exist in `apps/builder/messages/*`.
 */
export const AI_PROVIDER_SETTINGS_REGISTRY: readonly AIProviderSettingsEntry[] =
  [
    { slug: "openai", titleKey: "aiProviders.openai", icon: BotIcon },
    { slug: "gemini", titleKey: "aiProviders.gemini", icon: BotIcon },
    { slug: "claude", titleKey: "aiProviders.claude", icon: BotIcon },
    { slug: "deepseek", titleKey: "aiProviders.deepseek", icon: BotIcon },
    {
      slug: "openrouter",
      titleKey: "aiProviders.openrouter",
      icon: BotIcon,
    },
    { slug: "muse", titleKey: "aiProviders.muse", icon: BotIcon },
    {
      slug: "openai-compatible",
      titleKey: "aiProviders.openaiCompatible",
      icon: BotIcon,
    },
  ]
