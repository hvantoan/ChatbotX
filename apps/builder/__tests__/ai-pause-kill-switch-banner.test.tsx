import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

/**
 * CB-71 AC-04: the workspace-wide kill-switch banner.
 *
 * Admins read the switch itself (who/when/why) and can turn it off; everyone
 * else cannot read that procedure, so their banner is driven by the resolver
 * through the conversation state and stays read-only.
 */

const state = vi.hoisted(() => ({
  killSwitch: null as unknown,
  members: null as unknown,
  conversationState: null as unknown,
  invalidateQueries: vi.fn(),
}))

const dataForKey = (key: string) => {
  if (key === "killSwitch") {
    return state.killSwitch
  }
  return key === "members" ? state.members : state.conversationState
}

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: string[] }) => ({
    data: dataForKey(options.queryKey[0] ?? ""),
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
  disableKillSwitch: vi.fn(async () => ({})),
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
      getKillSwitch: { queryOptions: queryOptions("killSwitch") },
      getConversationState: { queryOptions: queryOptions("conversationState") },
    },
    workspaceMembersAPI: {
      listWorkspaceMembersAuthenticatedAPI: {
        queryOptions: queryOptions("members"),
      },
    },
  },
}))

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { AiKillSwitchBanner } = await import(
  "../src/features/ai-pause/components/ai-kill-switch-banner"
)

describe("AiKillSwitchBanner", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (canManage: boolean, conversationId: string | null = null) => {
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AiKillSwitchBanner
            canManage={canManage}
            conversationId={conversationId}
            workspaceId="ws-1"
          />
        </NextIntlClientProvider>,
      )
    })
  }

  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    )
  const click = (label: string) =>
    act(() => {
      button(label)?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    clientMocks.disableKillSwitch.mockClear()
    state.invalidateQueries.mockClear()
    state.killSwitch = { enabled: false }
    state.members = { data: [] }
    state.conversationState = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    for (const node of document.body.querySelectorAll('[role="alertdialog"]')) {
      node.remove()
    }
  })

  test("nothing renders while the switch is off", () => {
    render(true)
    expect(container.textContent).toBe("")
  })

  test("an enabled switch names the actor, the time and the reason", () => {
    state.killSwitch = {
      enabled: true,
      enabledAt: new Date("2026-01-05T09:30:00Z"),
      enabledByUserId: "user-9",
      reason: "Testing the bot",
    }
    state.members = {
      data: [{ userId: "user-9", user: { id: "user-9", name: "Lan" } }],
    }
    render(true)

    expect(container.textContent).toContain(
      "The AI is off for this entire workspace",
    )
    expect(container.textContent).toContain("Turned off by Lan")
    expect(container.textContent).toContain("Testing the bot")
    expect(button("Turn the AI back on")).toBeDefined()
  })

  test("turning it back on is confirmed before the switch is disabled", () => {
    state.killSwitch = {
      enabled: true,
      enabledAt: new Date("2026-01-05T09:30:00Z"),
      enabledByUserId: "user-9",
      reason: null,
    }
    state.members = {
      data: [{ userId: "user-9", user: { id: "user-9", name: "Lan" } }],
    }
    render(true)
    click("Turn the AI back on")

    expect(document.body.textContent).toContain("Turn the AI back on?")
    expect(clientMocks.disableKillSwitch).not.toHaveBeenCalled()

    click("Turn it back on")
    expect(clientMocks.disableKillSwitch).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
    expect(state.invalidateQueries).toHaveBeenCalled()
  })

  test("a member sees the fact without the disable action", () => {
    state.conversationState = {
      conversationId: "conv-1",
      paused: true,
      reason: "kill_switch",
      resumeAt: null,
      source: null,
      mode: null,
      pausedUntil: null,
      pausedAt: null,
      pausedByUserId: null,
    }
    render(false, "conv-1")

    expect(container.textContent).toContain(
      "The AI is off for this entire workspace",
    )
    expect(button("Turn the AI back on")).toBeUndefined()
    expect(button("Turn it back on")).toBeUndefined()
  })

  test("a member's banner stays quiet when the switch is not what paused them", () => {
    state.conversationState = {
      conversationId: "conv-1",
      paused: true,
      reason: "conversation",
      resumeAt: null,
      source: null,
      mode: "indefinite",
      pausedUntil: null,
      pausedAt: null,
      pausedByUserId: null,
    }
    render(false, "conv-1")
    expect(container.textContent).toBe("")
  })
})
