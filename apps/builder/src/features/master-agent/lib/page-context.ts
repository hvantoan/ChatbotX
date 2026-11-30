/**
 * Page context sent with a Master Agent turn.
 *
 * The agent gets the page the operator is on so "this flow" resolves without a
 * follow-up question — nothing more. Resource DATA is deliberately absent: the
 * agent reads whatever it needs through the public API with the caller's own
 * permissions, so a forged context can only mislead the framing, never widen
 * access.
 */
export type MasterAgentPageContext = {
  page: string
  resource?: string
  id?: string
}

/**
 * Detail routes whose id is worth sending. Each entry maps the URL segment
 * after the page to the resource name the agent understands, so
 * `/space/ws/flows/123` becomes `{ page: "flows", resource: "flow", id }`
 * rather than the agent guessing from a bare id.
 */
const DETAIL_PAGES: Readonly<Record<string, string>> = {
  broadcasts: "broadcast",
  contacts: "contact",
  exchanges: "exchange",
  flows: "flow",
  pipelines: "pipeline",
  products: "product",
  questionnaires: "questionnaire",
  sequences: "sequence",
  templates: "template",
  triggers: "trigger",
}

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/

/**
 * `/space/{workspaceId}/...` pathname → the bounded context the API accepts.
 * Unknown or unsafe segments are dropped rather than forwarded, and a page with
 * no recognised detail route sends `{ page }` only.
 */
export function buildMasterAgentPageContext(
  pathname: string,
): MasterAgentPageContext | null {
  const segments = pathname.split("/").filter((segment) => segment.length > 0)
  const spaceIndex = segments.indexOf("space")
  if (spaceIndex === -1) {
    return null
  }
  // segments: space, {workspaceId}, page, ...
  const page = segments[spaceIndex + 2]
  if (!page) {
    return null
  }
  if (!SAFE_SEGMENT.test(page)) {
    return null
  }

  const detailSegment = segments[spaceIndex + 3]
  const resource = DETAIL_PAGES[page]
  if (!(detailSegment && resource && SAFE_SEGMENT.test(detailSegment))) {
    return { page }
  }
  return { page, resource, id: detailSegment }
}
