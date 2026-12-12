import { aiProviderHealthService } from "@inboxos.io/business"
import { getIdFromParams } from "@inboxos.io/utils"
import type { ReactNode } from "react"
import { buildProviderRowHealth } from "@/features/ai-providers/lib/row-health"
import { AiProvidersAccordionShell } from "./ai-providers-accordion-shell"

/**
 * Server shell: every AI provider is a real route under this layout, so only
 * the opened provider's page runs (the same shape as Settings → Integrations).
 * Sức khỏe provider (CB-79) được đọc ở đây để mỗi dòng có chấm trạng thái.
 */
export default async function AiProvidersLayout({
  children,
  params,
}: {
  children?: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  const overview = workspaceId
    ? await aiProviderHealthService.getOverview({ workspaceId })
    : null

  return (
    <AiProvidersAccordionShell
      rowHealth={
        overview ? buildProviderRowHealth(overview.providers) : undefined
      }
    >
      {children}
    </AiProvidersAccordionShell>
  )
}
