import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const storeState = {
  activeConversationId: null as string | null,
  aiTurnStatuses: {} as Record<string, { startedAt: number }>,
  messages: [] as Array<{ contentAttributes?: unknown }>,
  clearExpiredAiTurnStatuses: vi.fn(),
}

vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { BotStatusIcon, resolveConversationBotStatus } = await import(
  "@/features/messages/components/bot-status-icon"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderIntoDom(element: ReactElement) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(element)
  })
  return container
}

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  container?.remove()
  container = null
  root = null
})

describe("resolveConversationBotStatus", () => {
  test("prioritizes replying over error, active, and off", () => {
    expect(
      resolveConversationBotStatus({
        conversation: { botEnabled: false, botResumeAt: null },
        isReplying: true,
        fallbackActivity: {
          type: "aiFallbackActivity",
          reasonCode: "ai_error",
        },
      }),
    ).toEqual({ kind: "replying" })
  })

  test("returns error only when bot is inactive and fallback activity is present", () => {
    expect(
      resolveConversationBotStatus({
        conversation: { botEnabled: false, botResumeAt: null },
        isReplying: false,
        fallbackActivity: {
          type: "aiFallbackActivity",
          reasonCode: "ai_error",
        },
      }),
    ).toEqual({
      kind: "error",
      activity: { type: "aiFallbackActivity", reasonCode: "ai_error" },
    })

    expect(
      resolveConversationBotStatus({
        conversation: { botEnabled: true, botResumeAt: null },
        isReplying: false,
        fallbackActivity: {
          type: "aiFallbackActivity",
          reasonCode: "ai_error",
        },
      }),
    ).toEqual({ kind: "active" })
  })

  test("returns off when bot is inactive without fallback activity", () => {
    expect(
      resolveConversationBotStatus({
        conversation: { botEnabled: false, botResumeAt: null },
        isReplying: false,
        fallbackActivity: undefined,
      }),
    ).toEqual({ kind: "off" })
  })
})

describe("BotStatusIcon", () => {
  beforeEach(() => {
    storeState.activeConversationId = null
    storeState.aiTurnStatuses = {}
    storeState.messages = []
    storeState.clearExpiredAiTurnStatuses.mockClear()
  })

  test("renders error state from conversation preview message", () => {
    const dom = renderIntoDom(
      <BotStatusIcon
        conversation={{
          id: "conv-1",
          botEnabled: false,
          botResumeAt: null,
          messages: [
            {
              contentAttributes: {
                type: "aiFallbackActivity",
                reasonCode: "ai_error",
              },
            },
          ] as never,
        }}
      />,
    )

    const indicator = dom.querySelector('[role="img"]')
    expect(indicator?.getAttribute("data-bot-status")).toBe("error")
    expect(indicator?.getAttribute("aria-label")).toBe(
      "messages.aiFallbackActivity.aiError",
    )
  })

  test("renders replying state when aiTurnStatuses entry is active", () => {
    storeState.aiTurnStatuses = {
      "conv-1": { startedAt: Date.now() },
    }
    const dom = renderIntoDom(
      <BotStatusIcon
        conversation={{
          id: "conv-1",
          botEnabled: true,
          botResumeAt: null,
          messages: [],
        }}
      />,
    )

    const indicator = dom.querySelector('[role="img"]')
    expect(indicator?.getAttribute("data-bot-status")).toBe("replying")
    expect(indicator?.getAttribute("aria-label")).toBe(
      "messages.botStatus.replying",
    )
  })

  test("prefers latest active thread message over stale preview message", () => {
    storeState.activeConversationId = "conv-1"
    storeState.messages = [
      {
        contentAttributes: {
          type: "aiFallbackActivity",
          reasonCode: "ai_error",
        },
      },
      { contentAttributes: {} },
    ]
    const dom = renderIntoDom(
      <BotStatusIcon
        conversation={{
          id: "conv-1",
          botEnabled: false,
          botResumeAt: null,
          messages: [
            {
              contentAttributes: {
                type: "aiFallbackActivity",
                reasonCode: "ai_error",
              },
            },
          ] as never,
        }}
      />,
    )

    const indicator = dom.querySelector('[role="img"]')
    expect(indicator?.getAttribute("data-bot-status")).toBe("off")
  })

  test("renders interactive button trigger for error state when interactive is enabled", () => {
    const dom = renderIntoDom(
      <BotStatusIcon
        conversation={{
          id: "conv-1",
          botEnabled: false,
          botResumeAt: null,
          messages: [
            {
              contentAttributes: {
                type: "aiFallbackActivity",
                reasonCode: "ai_error",
              },
            },
          ] as never,
        }}
        interactive
        onEnableBot={vi.fn()}
        workspaceId="ws-1"
      />,
    )

    const trigger = dom.querySelector("button")
    expect(trigger?.getAttribute("data-bot-status")).toBe("error")
    expect(trigger?.getAttribute("aria-label")).toBe(
      "messages.aiFallbackActivity.aiError",
    )
  })
})
