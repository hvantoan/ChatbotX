import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

/**
 * CB-71 AC-03: the pending AI draft above the composer. The panel must never
 * send anything by itself — Use hands the text to the composer (the composer
 * attributes it on send) and Dismiss resolves it as `skipped/dismissed`.
 */

const state = vi.hoisted(() => ({
  draft: null as unknown,
  agents: null as unknown,
  invalidateQueries: vi.fn(),
}))

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: string[] }) => ({
    data: options.queryKey[0] === "agents" ? state.agents : state.draft,
  }),
  useQueryClient: () => ({ invalidateQueries: state.invalidateQueries }),
  useMutation: (options: {
    mutationFn: (input: unknown) => unknown
    onSuccess?: () => void
  }) => ({
    mutate: (input: unknown) => {
      options.mutationFn(input)
      options.onSuccess?.()
    },
    isPending: false,
  }),
}))

const clientMocks = vi.hoisted(() => ({
  markDraft: vi.fn(async () => ({})),
}))
vi.mock("@/lib/orpc/orpc", () => ({ client: { aiPauseAPIs: clientMocks } }))

const queryOptions = (key: string) => (options: Record<string, unknown>) => ({
  queryKey: [key],
  ...options,
})
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiPauseAPIs: {
      key: () => ["aiPause"],
      getLatestDraft: { queryOptions: queryOptions("draft") },
    },
    aiAgentsAPI: { listAIAgentsAPI: { queryOptions: queryOptions("agents") } },
  },
}))

const { AiDraftPanel } = await import(
  "../src/features/ai-pause/components/ai-draft-panel"
)

const draft = (overrides: Record<string, unknown> = {}) => ({
  draft: {
    id: "draft-1",
    conversationId: "conv-1",
    triggerMessageId: "42",
    content: "Chào anh, em có thể giúp gì ạ?",
    status: "pending",
    skipReason: null,
    reason: "ai_paused",
    sentMessageId: null,
    aiAgentId: null,
    createdAt: new Date("2026-01-05T09:00:00Z"),
    resolvedAt: null,
    ...overrides,
  },
})

describe("AiDraftPanel", () => {
  let container: HTMLDivElement
  let root: Root
  const onUse = vi.fn()

  const render = (suppressed = false) => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AiDraftPanel
            conversationId="conv-1"
            onUse={onUse}
            suppressed={suppressed}
            workspaceId="ws-1"
          />
        </NextIntlClientProvider>,
      )
    })
  }

  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    )
  const click = (label: string) =>
    act(() => {
      button(label)?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    onUse.mockClear()
    clientMocks.markDraft.mockClear()
    state.invalidateQueries.mockClear()
    state.agents = []
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("a pending draft carries its text, its reason and its producer", () => {
    state.draft = draft()
    state.agents = [{ id: "7", name: "Sales bot" }]
    state.draft = draft({ aiAgentId: "7" })
    render()

    expect(container.textContent).toContain("AI suggestion")
    expect(container.textContent).toContain("AI paused")
    expect(container.textContent).toContain("Chào anh, em có thể giúp gì ạ?")
    expect(container.textContent).toContain("by Sales bot")
  })

  test("a bot-off draft says the bot is off instead", () => {
    state.draft = draft({ reason: "bot_off" })
    render()
    expect(container.textContent).toContain("bot is off")
  })

  test("Use only fills the composer — nothing is sent and the draft stays pending", () => {
    state.draft = draft()
    render()
    click("Use")

    expect(onUse).toHaveBeenCalledWith(
      "Chào anh, em có thể giúp gì ạ?",
      "draft-1",
      "Chào anh, em có thể giúp gì ạ?",
    )
    expect(clientMocks.markDraft).not.toHaveBeenCalled()
  })

  test("Dismiss resolves the draft as skipped/dismissed", () => {
    state.draft = draft()
    render()
    click("Dismiss")

    expect(clientMocks.markDraft).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      draftId: "draft-1",
      status: "skipped",
      skipReason: "dismissed",
    })
  })

  test("the composer holding the draft keeps the panel out of the way", () => {
    state.draft = draft()
    render(true)
    expect(container.textContent).not.toContain("AI suggestion")
  })

  test("a draft superseded by the worker disappears on the next answer", () => {
    state.draft = draft()
    render()
    expect(container.textContent).toContain("AI suggestion")

    state.draft = { draft: null }
    render()
    expect(container.textContent).not.toContain("AI suggestion")
  })

  test("a long draft collapses behind show more instead of pushing the composer", () => {
    state.draft = draft({ content: "x".repeat(400) })
    render()

    expect(button("Show more")).toBeDefined()
    click("Show more")
    expect(button("Show less")).toBeDefined()
  })
})
