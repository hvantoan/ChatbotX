import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

/**
 * CB-71 AC-01/AC-02: the AI state badge and its pause menu.
 *
 * The query layer is replaced by a controllable stub (the real oRPC call is
 * exercised by the API's own tests); what is under test here is the mapping
 * from resolver answers to the badge label, the wall-clock expiry, and the
 * exact payload each menu action writes.
 */

const state = vi.hoisted(() => ({
  conversationState: null as unknown,
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
  mutationFn: null as ((input?: unknown) => unknown) | null,
}))

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: state.conversationState }),
  useQueryClient: () => ({
    invalidateQueries: state.invalidateQueries,
    setQueryData: state.setQueryData,
  }),
  useMutation: (options: {
    mutationFn: (input?: unknown) => unknown
    onSuccess?: () => void
  }) => {
    state.mutationFn = options.mutationFn
    return {
      mutate: (input?: unknown) => {
        // The stub resolves immediately, so the success side effects (cache
        // invalidation) run in the same tick as the click.
        options.mutationFn(input)
        options.onSuccess?.()
      },
      isPending: false,
    }
  },
}))

const clientMocks = vi.hoisted(() => ({
  setConversationPause: vi.fn(async () => ({})),
  resumeConversation: vi.fn(async () => ({})),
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
      getConversationState: {
        queryOptions: queryOptions("conversationState"),
      },
      getLatestDraft: {
        queryOptions: queryOptions("latestDraft"),
      },
    },
  },
}))

const { AiPauseBadge } = await import(
  "../src/features/ai-pause/components/ai-pause-badge"
)

type StateOverrides = {
  paused?: boolean
  reason?:
    | "kill_switch"
    | "schedule"
    | "conversation"
    | "channel_default"
    | "workspace_default"
    | null
  resumeAt?: Date | null
}

const conversationState = (overrides: StateOverrides = {}) => ({
  conversationId: "conv-1",
  paused: overrides.paused ?? false,
  reason: overrides.reason ?? null,
  resumeAt: overrides.resumeAt ?? null,
  source: null,
  mode: null,
  pausedUntil: null,
  pausedAt: null,
  pausedByUserId: null,
})

describe("AiPauseBadge", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (canPause = true) => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AiPauseBadge
            canPause={canPause}
            conversationId="conv-1"
            workspaceId="ws-1"
          />
        </NextIntlClientProvider>,
      )
    })
  }

  const badgeButton = () => container.querySelector<HTMLElement>("[aria-label]")

  const openMenu = () =>
    act(() => {
      badgeButton()?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  const menuItem = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.trim() === label)

  const clickMenu = (label: string) =>
    act(() => {
      menuItem(label)?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    state.invalidateQueries.mockClear()
    state.setQueryData.mockClear()
    state.mutationFn = null
    clientMocks.setConversationPause.mockClear()
    clientMocks.resumeConversation.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  test("a running conversation names the AI as replying", () => {
    state.conversationState = conversationState()
    render()
    expect(container.textContent).toContain("AI is replying")
  })

  test.each([
    ["conversation", "AI paused"],
    ["channel_default", "AI paused · channel default"],
    ["schedule", "AI paused · schedule"],
    ["kill_switch", "AI paused · workspace switch"],
  ] as const)("a %s pause renders its own label", (reason, label) => {
    state.conversationState = conversationState({ paused: true, reason })
    render()
    expect(container.textContent).toContain(label)
  })

  test("a timed pause shows the local resume time and flips to running once it passes", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-01-05T09:00:00Z"))
    state.conversationState = conversationState({
      paused: true,
      reason: "conversation",
      resumeAt: new Date("2026-01-05T09:00:30Z"),
    })
    render()
    expect(container.textContent).toContain("resumes")

    // The clock passes resumeAt with no refetch: the badge must follow it.
    act(() => {
      vi.setSystemTime(new Date("2026-01-05T09:01:00Z"))
      vi.advanceTimersByTime(2000)
    })
    expect(container.textContent).toContain("AI is replying")
  })

  test("pausing for 15 minutes writes a timed pause and refreshes the state", () => {
    state.conversationState = conversationState()
    render()
    openMenu()
    clickMenu("Pause for 15 minutes")

    expect(clientMocks.setConversationPause).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      mode: "timed",
      durationMinutes: 15,
    })
    expect(state.invalidateQueries).toHaveBeenCalled()
  })

  test("until end of day is resolved by the server, not by the browser clock", () => {
    state.conversationState = conversationState()
    render()
    openMenu()
    clickMenu("Pause until end of day")

    expect(clientMocks.setConversationPause).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      mode: "timed",
      untilEndOfDay: true,
    })
  })

  test("a conversation pause offers resume, and resume writes the override", () => {
    state.conversationState = conversationState({
      paused: true,
      reason: "conversation",
    })
    render()
    openMenu()
    clickMenu("Resume now")

    expect(clientMocks.resumeConversation).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-1",
    })
    expect(state.setQueryData).toHaveBeenCalledWith(["latestDraft"], {
      draft: null,
    })
  })

  test("a higher pause source explains itself instead of offering actions that cannot win", () => {
    state.conversationState = conversationState({
      paused: true,
      reason: "kill_switch",
    })
    render()
    openMenu()

    expect(document.querySelectorAll('[role="menuitem"]').length).toBe(0)
    expect(document.body.textContent).toContain(
      "The workspace AI switch is off",
    )
  })

  test("a member without pause permission gets a read-only badge with a tooltip", () => {
    state.conversationState = conversationState({
      paused: true,
      reason: "conversation",
    })
    render(false)

    expect(container.textContent).toContain("AI paused")
    expect(container.querySelector("button")).toBeNull()
  })
})
