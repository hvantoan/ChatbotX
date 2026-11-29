"use client"

import { useParams } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { RouteAccordionShell } from "@/components/route-accordion-shell"
import { AI_PROVIDER_SETTINGS_REGISTRY } from "@/features/ai-providers/settings-registry"

/** Settings → AI Providers list — same navigation shape as Integrations. */
export function AiProvidersAccordionShell({
  children,
}: {
  readonly children?: ReactNode
}) {
  const t = useTranslations()
  const params = useParams<{ workspaceId: string }>()

  return (
    <RouteAccordionShell
      basePath={`/space/${params.workspaceId}/settings/ai-providers`}
      items={AI_PROVIDER_SETTINGS_REGISTRY.map((provider) => ({
        value: provider.slug,
        label: (
          <div className="flex items-center gap-2">
            <provider.icon size={24} />
            {t(provider.titleKey as Parameters<typeof t>[0])}
          </div>
        ),
      }))}
    >
      {children}
    </RouteAccordionShell>
  )
}
