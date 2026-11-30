import { getIdFromParams } from "@inboxos.io/utils"
import { notFound, redirect } from "next/navigation"

/**
 * The Master Agent lives in the floating launcher now; its configuration moved
 * to Settings → Master Agent. This route stays as a redirect so old links and
 * bookmarks land on the workspace home instead of a 404.
 */
export default async function LegacyMasterAgentPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  return redirect(`/space/${workspaceId}`)
}
