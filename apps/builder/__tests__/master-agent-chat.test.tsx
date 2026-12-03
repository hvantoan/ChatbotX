import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { MasterAgentChat } from "../src/features/master-agent/components/master-agent-chat"

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }))

const sessionView = {
  sessionId: "session-1",
  status: "completed" as const,
  messages: [
    {
      id: "m-1",
      role: "user" as const,
      content: "Plan the launch\nsecond line",
      status: "completed" as const,
      createdAt: new Date("2026-12-01T10:00:00Z"),
      trace: null,
    },
    {
      id: "m-2",
      role: "assistant" as const,
      content:
        "## Steps\n\n- audit\n- publish\n\n| Step | Owner |\n| --- | --- |\n| audit | me |\n\n```ts\nconst a = 1\n```",
      status: "completed" as const,
      createdAt: new Date("2026-12-01T10:00:05Z"),
      trace: null,
    },
  ],
  pendingActions: [],
}

vi.mock("@/lib/orpc/query", () => {
  const queryKey = (input: unknown) => ["master-agent-session", input]
  return {
    orpc: {
      masterAgentAPIs: {
        confirmMasterAgentPendingActionAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: async () => sessionView,
            ...options,
          }),
        },
        getMasterAgentSessionAPI: {
          key: () => ["master-agent-session"],
          queryKey,
          queryOptions: (options: { input: unknown }) => ({
            queryKey: queryKey(options.input),
            queryFn: async () => sessionView,
          }),
        },
        rejectMasterAgentPendingActionAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: async () => sessionView,
            ...options,
          }),
        },
        sendMasterAgentMessageAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: (input: { message: string }) => {
              sendMessage(input)
              return Promise.resolve(sessionView)
            },
            ...options,
          }),
        },
      },
    },
  }
})

describe("MasterAgentChat", () => {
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
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    queryClient.clear()
    container.remove()
    sendMessage.mockReset()
  })

  const setTextareaValue = (
    value: string,
  ): HTMLTextAreaElement | null | undefined => {
    const textarea = container.querySelector("textarea")
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(textarea, value)
      textarea?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return textarea
  }

  const findSendButton = () =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Send"),
    )

  const render = async (sessionId = "session-1") => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <MasterAgentChat sessionId={sessionId} workspaceId="ws-1" />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    // Let the session query settle before asserting on its content.
    for (let tick = 0; tick < 10; tick += 1) {
      if (container.querySelector('[data-slot="message"]')) {
        return
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }

  test("renders an assistant reply as markdown", async () => {
    await render()

    expect(container.querySelector("h2")?.textContent).toBe("Steps")
    expect(container.querySelectorAll("ul li")).toHaveLength(2)
    expect(container.querySelector("table th")?.textContent).toBe("Step")
    expect(container.querySelector("pre code")?.textContent?.trim()).toBe(
      "const a = 1",
    )
  })

  test("keeps the user's own message as plain text", async () => {
    await render()

    const paragraphs = Array.from(container.querySelectorAll("p"))
    const userParagraph = paragraphs.find((node) =>
      node.textContent?.includes("Plan the launch"),
    )
    expect(userParagraph?.textContent).toBe("Plan the launch\nsecond line")
  })

  test("sends the trimmed message and clears the input", async () => {
    await render()

    setTextareaValue("  audit the launch  ")

    const sendButton = findSendButton()
    act(() => {
      sendButton?.click()
    })
    // The mutation runs a promise; let it settle before asserting.
    for (let tick = 0; tick < 5; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "audit the launch",
        workspaceId: "ws-1",
      }),
    )
    expect(container.querySelector("textarea")?.value).toBe("")
  })

  test("keeps Send reachable for a long multi-line draft", async () => {
    await render()

    const draft = Array.from(
      { length: 50 },
      (_, index) => `line ${index}`,
    ).join("\n")
    setTextareaValue(draft)

    const sendButton = findSendButton() as HTMLButtonElement | undefined
    expect(sendButton).toBeDefined()
    expect(sendButton?.disabled).toBe(false)
    expect(container.querySelector("textarea")?.value).toBe(draft)
  })

  test("gives each session a fresh scroll container", async () => {
    await render("session-1")
    const firstScroller = container.querySelector(
      '[data-slot="message-scroller"]',
    )

    await render("session-2")
    const secondScroller = container.querySelector(
      '[data-slot="message-scroller"]',
    )

    expect(firstScroller).not.toBeNull()
    expect(secondScroller).not.toBeNull()
    // A new key remounts the scroller, so session B starts at its own (latest)
    // position instead of inheriting where session A was scrolled to.
    expect(secondScroller).not.toBe(firstScroller)
  })
})
