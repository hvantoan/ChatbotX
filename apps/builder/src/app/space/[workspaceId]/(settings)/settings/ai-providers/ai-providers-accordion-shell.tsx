"use client"

import { cn } from "@inboxos.io/ui/lib/utils"
import { useParams } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { RouteAccordionShell } from "@/components/route-accordion-shell"
import type { ProviderRowHealth } from "@/features/ai-providers/lib/row-health"
import { AI_PROVIDER_SETTINGS_REGISTRY } from "@/features/ai-providers/settings-registry"

/** Settings → AI Providers list — same navigation shape as Integrations. */
export function AiProvidersAccordionShell({
  children,
  rowHealth,
}: {
  readonly children?: ReactNode
  readonly rowHealth?: ProviderRowHealth
}) {
  const t = useTranslations()
  const params = useParams<{ workspaceId: string }>()

  return (
    <RouteAccordionShell
      basePath={`/space/${params.workspaceId}/settings/ai-providers`}
      items={AI_PROVIDER_SETTINGS_REGISTRY.map((provider) => {
        const state = rowHealth?.[provider.slug]
        return {
          value: provider.slug,
          label: (
            <div className="flex items-center gap-2">
              <provider.icon size={24} />
              {t(provider.titleKey as Parameters<typeof t>[0])}
              {state && state !== "healthy" ? (
                <span
                  aria-label={t(
                    `aiProviders.health.state.${state}` as Parameters<
                      typeof t
                    >[0],
                  )}
                  className={cn(
                    "size-2 rounded-full",
                    state === "invalidKey" ? "bg-destructive" : "bg-amber-500",
                  )}
                  role="status"
                />
              ) : null}
            </div>
          ),
        }
      })}
    >
      {children}
    </RouteAccordionShell>
  )
}
