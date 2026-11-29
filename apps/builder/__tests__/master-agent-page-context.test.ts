// @vitest-environment node

import { describe, expect, test } from "vitest"
import { buildMasterAgentPageContext } from "../src/features/master-agent/lib/page-context"

describe("buildMasterAgentPageContext", () => {
  test("a list page sends the page only", () => {
    expect(buildMasterAgentPageContext("/space/ws-1/contacts")).toEqual({
      page: "contacts",
    })
  })

  test("a known detail page sends its resource and id", () => {
    expect(buildMasterAgentPageContext("/space/ws-1/flows/123")).toEqual({
      page: "flows",
      resource: "flow",
      id: "123",
    })
  })

  test("an unknown detail segment is dropped instead of guessed", () => {
    expect(
      buildMasterAgentPageContext("/space/ws-1/settings/master-agent"),
    ).toEqual({ page: "settings" })
  })

  test("a link-shaped id never reaches the API", () => {
    expect(buildMasterAgentPageContext("/space/ws-1/flows/..%2Fadmin")).toEqual(
      { page: "flows" },
    )
  })

  test("outside the workspace there is no context at all", () => {
    expect(buildMasterAgentPageContext("/admin/workspaces")).toBeNull()
    expect(buildMasterAgentPageContext("/")).toBeNull()
  })

  test("the workspace root has no page to report", () => {
    expect(buildMasterAgentPageContext("/space/ws-1")).toBeNull()
  })
})
