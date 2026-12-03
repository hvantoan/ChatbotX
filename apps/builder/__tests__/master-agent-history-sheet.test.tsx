import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { MasterAgentHistorySheet } from "../src/features/master-agent/components/master-agent-history-sheet"
import { MasterAgentPanel } from "../src/features/master-agent/components/master-agent-panel"
import { useMasterAgentPanelStore } from "../src/features/master-agent/provider/panel-store"

const { sessionInputs, sessionQuery } = vi.hoisted(() => ({
  sessionInputs: [] as Record<string, unknown>[],
  sessionQuery: { fail: false },
}))

const sessions = [
  {
    sessionId: "session-1",
    lastMessageAt: new Date("2026-12-03T09:00:00Z"),
    status: "completed" as const,
    preview: "Plan the launch",
    pendingActionCount: 0,
  },
]

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    masterAgentAPIs: {
      listMasterAgentSessionsAPI: {
        queryOptions: (options: { input: Record<string, unknown> }) => {
          sessionInputs.push(options.input)
          return {
            queryKey: ["master-agent-sessions", options.input],
            queryFn: () => {
              if (sessionQuery.fail) {
                return Promise.reject(new Error("search unavailable"))
              }
              // A keyword that matches nothing looks like an empty page.
              return Promise.resolve({
                sessions: options.input.q ? [] : sessions,
                nextCursor: null,
              })
            },
          }
        },
      },
    },
  },
}))

// The panel's chat body has its own suite; here only its placement matters.
vi.mock("../src/features/master-agent/components/master-agent-chat", () => ({
  MasterAgentChat: () => <div data-testid="master-agent-chat" />,
}))

const flush = async () => {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const wait = async (ms: number) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

const findButton = (label: string) =>
  Array.from(document.body.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  )

describe("Master Agent history sheet", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  const onOpenChange = vi.fn()
  const onSelect = vi.fn()
  const onNewSession = vi.fn()

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    sessionInputs.length = 0
    sessionQuery.fail = false
    onOpenChange.mockReset()
    onSelect.mockReset()
    onNewSession.mockReset()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    queryClient.clear()
    container.remove()
    useMasterAgentPanelStore.setState({ open: false })
  })

  const renderSheet = async () => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <MasterAgentHistorySheet
              activeSessionId={null}
              onNewSession={onNewSession}
              onOpenChange={onOpenChange}
              onSelect={onSelect}
              open
              workspaceId="ws-1"
            />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    await flush()
  }

  test("lists the caller's sessions without a keyword", async () => {
    await renderSheet()

    expect(document.body.textContent).toContain("Plan the launch")
    expect(sessionInputs.at(-1)).toMatchObject({
      workspaceId: "ws-1",
      q: undefined,
    })
  })

  test("forwards the typed keyword after the debounce", async () => {
    await renderSheet()

    const input = document.body.querySelector(
      'input[type="search"]',
    ) as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "zoom")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await wait(350)
    await flush()

    expect(sessionInputs.at(-1)).toMatchObject({
      workspaceId: "ws-1",
      q: "zoom",
    })
  })

  test("clamps a pasted keyword to the schema limit and explains the empty result", async () => {
    await renderSheet()

    const input = document.body.querySelector(
      'input[type="search"]',
    ) as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "a".repeat(250))
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await wait(350)
    await flush()

    const sent = sessionInputs.at(-1) as { q?: string }
    expect(sent.q).toBe("a".repeat(200))
    expect(input.value).toHaveLength(200)
    // Not a blank list: the empty page says why it is empty.
    expect(document.body.textContent).toContain(
      "No session matches that keyword.",
    )
  })

  test("a failed search says so instead of leaving the list blank", async () => {
    sessionQuery.fail = true
    await renderSheet()

    expect(document.body.textContent).toContain(
      "Could not load your sessions. Please try again.",
    )

    const input = document.body.querySelector(
      'input[type="search"]',
    ) as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "zoom")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await wait(350)
    await flush()

    expect(document.body.textContent).toContain(
      "Could not search your sessions. Please try again.",
    )
  })

  test("choosing a session opens it and closes the sheet", async () => {
    await renderSheet()

    act(() => {
      findButton("Plan the launch")?.click()
    })

    expect(onSelect).toHaveBeenCalledWith("session-1")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("New starts a session and closes the sheet", async () => {
    await renderSheet()

    act(() => {
      findButton("New")?.click()
    })

    expect(onNewSession).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe("Master Agent panel", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    sessionInputs.length = 0
    useMasterAgentPanelStore.setState({ open: true, activeSessionId: null })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    queryClient.clear()
    container.remove()
    useMasterAgentPanelStore.setState({ open: false })
  })

  const renderPanel = async () => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <MasterAgentPanel
              canManage
              context={null}
              ready
              workspaceId="ws-1"
            />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    await flush()
  }

  test("the body is the chat, and history sits behind the header button", async () => {
    await renderPanel()

    expect(
      container.querySelector('[data-testid="master-agent-chat"]'),
    ).not.toBeNull()
    expect(
      container.querySelector('button[aria-label="Chat history"]'),
    ).not.toBeNull()
    // No session list in the body: nothing fetches sessions until the sheet opens.
    expect(sessionInputs).toHaveLength(0)
    expect(container.textContent).not.toContain("Plan the launch")
  })

  test("reopening the panel starts on the chat, not the history sheet", async () => {
    await renderPanel()

    act(() => {
      ;(
        container.querySelector(
          'button[aria-label="Chat history"]',
        ) as HTMLButtonElement | null
      )?.click()
    })
    await flush()
    expect(document.body.querySelector('input[type="search"]')).not.toBeNull()

    act(() => {
      ;(
        container.querySelector(
          'button[aria-label="Close"]',
        ) as HTMLButtonElement | null
      )?.click()
    })
    await flush()

    useMasterAgentPanelStore.setState({ open: true })
    await renderPanel()

    expect(document.body.querySelector('input[type="search"]')).toBeNull()
  })
})
