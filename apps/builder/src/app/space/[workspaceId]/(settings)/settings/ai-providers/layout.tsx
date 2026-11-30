import type { ReactNode } from "react"
import { AiProvidersAccordionShell } from "./ai-providers-accordion-shell"

/**
 * Server shell: every AI provider is a real route under this layout, so only
 * the opened provider's page runs (the same shape as Settings → Integrations).
 */
export default function AiProvidersLayout({
  children,
}: {
  children?: ReactNode
}) {
  return <AiProvidersAccordionShell>{children}</AiProvidersAccordionShell>
}
