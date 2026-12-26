// @vitest-environment node

import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockUsePathname } = vi.hoisted(() => ({
  mockUsePathname: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  usePathname: mockUsePathname,
  useParams: () => ({ workspaceId: "ws-1" }),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { SettingsTab } = await import(
  "../src/app/space/[workspaceId]/(settings)/settings/tab"
)

const ACTIVE_LINK_PATTERN =
  /href="\/space\/ws-1\/settings\/([^"]+)"[^>]*class="[^"]*bg-primary\/10/g
const MOBILE_ACTIVE_PATTERN =
  /class="[^"]*bg-primary\/10[^"]*"[^>]*href="\/space\/ws-1\/settings\/([^"]+)"/g

function activeTabValues(html: string): string[] {
  const matches = new Set<string>()
  for (const match of html.matchAll(ACTIVE_LINK_PATTERN)) {
    if (match[1]) {
      matches.add(match[1])
    }
  }
  for (const match of html.matchAll(MOBILE_ACTIVE_PATTERN)) {
    if (match[1]) {
      matches.add(match[1])
    }
  }
  return [...matches]
}

describe("SettingsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("marks the channels tab active on the top-level channels route", () => {
    mockUsePathname.mockReturnValue("/space/ws-1/settings/channels")

    const html = renderToStaticMarkup(createElement(SettingsTab, {}))

    expect(activeTabValues(html)).toEqual(["channels"])
  })

  test("marks the channels tab active on a nested channel sub-route", () => {
    mockUsePathname.mockReturnValue("/space/ws-1/settings/channels/messenger")

    const html = renderToStaticMarkup(createElement(SettingsTab, {}))

    expect(activeTabValues(html)).toEqual(["channels"])
  })

  test("marks the integrations tab active on a nested integration sub-route", () => {
    mockUsePathname.mockReturnValue(
      "/space/ws-1/settings/integrations/google-sheets",
    )

    const html = renderToStaticMarkup(createElement(SettingsTab, {}))

    expect(activeTabValues(html)).toEqual(["integrations"])
  })
})
