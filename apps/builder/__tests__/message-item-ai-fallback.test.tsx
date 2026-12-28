import type { TenantSettings } from "@inboxos.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MessageItem } from "@/features/messages/components/message-item"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"
import { TenantProvider } from "@/features/tenant/tenant-settings-provider"

/** Echoes the key back so assertions never depend on the translated copy. */
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))

vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))

vi.mock("@/features/messages/components/whatsapp-call-card", () => ({
  WhatsappCallCard: () => null,
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

const tenantSettings = {
  storageUrl: "https://cdn.example.com",
} as unknown as TenantSettings

const renderItem = (
  message: MessageResourceWithRelations,
  props: { guestDisplay?: boolean } = {},
) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <TenantProvider settings={tenantSettings}>
        <MessageItem message={message} {...props} />
      </TenantProvider>,
    )
  })
  return container
}

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
  }
  container?.remove()
  container = null
  root = null
})

/**
 * The internal notice the worker writes when every AI provider and retry failed
 * (`fallback-handoff.ts`): a system activity row whose stored text is the
 * localized notice, and whose `contentAttributes` carry the reason code.
 */
const aiFallbackActivityMessage = (
  overrides: Partial<MessageResourceWithRelations> = {},
) =>
  ({
    id: "msg-activity-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    createdAt: new Date("2026-12-11T00:00:00Z"),
    messageType: "activity",
    type: "message",
    text: "AI gặp lỗi nên đã chuyển hội thoại cho nhân viên",
    deletedAt: null,
    attributes: null,
    attachments: [],
    contentAttributes: {
      type: "aiFallbackActivity",
      reasonCode: "ai_error",
    },
    ...overrides,
  }) as unknown as MessageResourceWithRelations

const activityLabel = (view: HTMLElement) =>
  view.querySelector("span.text-muted-foreground.text-xs")

/** Echoed key the CB-78 notice renders (the `next-intl` mock returns keys). */
const AI_FALLBACK_LABEL = "messages.aiFallbackActivity.aiError"

/**
 * Scopes the query to the CB-78 notice itself. The muted `text-xs` classes are
 * shared with `ThreadControlDivider`, so the bare `activityLabel` selector above
 * also matches an unrelated routing row — this helper additionally requires the
 * notice's own sentence.
 */
const aiFallbackLabel = (view: HTMLElement) =>
  Array.from(view.querySelectorAll("span")).find(
    (span) =>
      span.className.includes("text-muted-foreground") &&
      span.className.includes("text-xs") &&
      span.textContent === AI_FALLBACK_LABEL,
  ) ?? null

describe("an AI fallback activity row in the inbox", () => {
  test("renders one centered muted notice with a warning icon", () => {
    const view = renderItem(aiFallbackActivityMessage())
    const label = activityLabel(view)

    expect(label).not.toBeNull()
    expect(label?.textContent).toBe("messages.aiFallbackActivity.aiError")
    expect(label?.querySelector("svg")).not.toBeNull()
    expect(label?.className).toContain("text-xs")
    expect(label?.className).toContain("text-muted-foreground")
  })

  test("never shows the stored text a second time", () => {
    const view = renderItem(aiFallbackActivityMessage())

    // The row's stored text is the same sentence the notice renders; showing
    // both would duplicate it, so the raw text is suppressed.
    expect(view.textContent).not.toContain(
      "AI gặp lỗi nên đã chuyển hội thoại cho nhân viên",
    )
  })

  test("is invisible in the customer-facing Webchat widget", () => {
    const view = renderItem(aiFallbackActivityMessage(), { guestDisplay: true })

    expect(view.innerHTML).toBe("")
    expect(view.textContent).toBe("")
  })

  test("leaves an unrelated system activity row alone", () => {
    const view = renderItem(
      aiFallbackActivityMessage({
        contentAttributes: { type: "threadControl", event: "taken" },
        text: "A routing row",
      }),
    )

    // The row keeps its own renderer: the CB-78 notice is never built for it, so
    // neither its sentence nor its warning icon is present.
    expect(aiFallbackLabel(view)).toBeNull()
    expect(view.querySelector("svg")).toBeNull()
    // The routing divider renders the same muted classes, which is exactly why
    // the bare `activityLabel` selector cannot identify the CB-78 notice; the
    // row still shows its own localized divider text.
    expect(activityLabel(view)?.textContent).toBe(
      "conversationRouting.divider.takenOver",
    )
  })

  test("renders CB-86 reason codes and generate draft button in inbox", () => {
    const cases = [
      ["no_ai_agent", "messages.aiFallbackActivity.noAiAgent"],
      ["unsupported_message", "messages.aiFallbackActivity.unsupportedMessage"],
      ["stopped_mid_retry", "messages.aiFallbackActivity.stoppedMidRetry"],
    ] as const

    for (const [reasonCode, expectedKey] of cases) {
      const view = renderItem(
        aiFallbackActivityMessage({
          contentAttributes: {
            type: "aiFallbackActivity",
            reasonCode,
          },
        }),
      )
      expect(activityLabel(view)?.textContent).toBe(expectedKey)
      expect(view.textContent).toContain(
        "messages.aiFallbackActivity.generateDraft",
      )
      act(() => root?.unmount())
      container?.remove()
      container = null
      root = null
    }
  })
})
