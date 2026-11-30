import { getIdFromParams } from "@inboxos.io/utils"
import { notFound, redirect } from "next/navigation"

/**
 * AI providers moved to Settings → AI Providers. The old path stays as a
 * redirect so bookmarks, deep links and any doc still pointing here keep
 * working.
 */
export default async function LegacyIntegrationPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  return redirect(
    `/space/${workspaceId}/settings/ai-providers/openai-compatible`,
  )
}
