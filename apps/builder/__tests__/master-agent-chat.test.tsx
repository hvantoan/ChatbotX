import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { MasterAgentChat } from "../src/features/master-agent/components/master-agent-chat"

const { sendMessage, touch } = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  touch: { current: false },
}))

vi.mock("@inboxos.io/ui/hooks/use-touch-device", () => ({
  useIsTouchDevice: () => touch.current,
}))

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

let currentSessionView: {
  sessionId: string
  status: "completed" | "failed" | "pending"
  messages: Array<{
    id: string
    role: "user" | "assistant"
    content: string
    status: "completed" | "failed" | "pending"
    createdAt: Date
    trace: {
      errors?: Array<{ message: string }>
      steps?: Record<string, unknown>[]
    } | null
  }>
  pendingActions: unknown[]
} = sessionView

vi.mock("@/lib/orpc/query", () => {
  const queryKey = (input: unknown) => ["master-agent-session", input]
  return {
    orpc: {
      masterAgentAPIs: {
        confirmMasterAgentPendingActionAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: async () => currentSessionView,
            ...options,
          }),
        },
        getMasterAgentSessionAPI: {
          key: () => ["master-agent-session"],
          queryKey,
          queryOptions: (options: { input: unknown }) => ({
            queryKey: queryKey(options.input),
            queryFn: async () => currentSessionView,
          }),
        },
        rejectMasterAgentPendingActionAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: async () => currentSessionView,
            ...options,
          }),
        },
        sendMasterAgentMessageAPI: {
          mutationOptions: (options: Record<string, unknown>) => ({
            mutationFn: (input: { message: string }) => {
              sendMessage(input)
              return Promise.resolve(currentSessionView)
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
    touch.current = false
    currentSessionView = sessionView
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

  const pressEnter = ({
    shiftKey = false,
    isComposing = false,
    keyCode = 13,
  }: {
    shiftKey?: boolean
    isComposing?: boolean
    keyCode?: number
  } = {}) => {
    const textarea = container.querySelector("textarea")
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(event, "keyCode", { value: keyCode })
    if (isComposing) {
      Object.defineProperty(event, "isComposing", { value: true })
    }
    act(() => {
      textarea?.dispatchEvent(event)
    })
    return event
  }

  const settle = async () => {
    for (let tick = 0; tick < 5; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }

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

  test("Enter sends the draft", async () => {
    await render()

    setTextareaValue("  audit the launch  ")
    pressEnter()
    await settle()

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: "audit the launch" }),
    )
    expect(container.querySelector("textarea")?.value).toBe("")
  })

  test("Shift+Enter keeps the draft for a newline", async () => {
    await render()

    setTextareaValue("first line")
    const event = pressEnter({ shiftKey: true })
    await settle()

    expect(sendMessage).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector("textarea")?.value).toBe("first line")
  })

  test("an Enter that commits an IME composition does not send", async () => {
    await render()

    const draft = "nh\u1eadp l\u1ec7nh ti\u1ebfng Vi\u1ec7t"
    setTextareaValue(draft)
    const event = pressEnter({ isComposing: true })
    await settle()

    expect(sendMessage).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector("textarea")?.value).toBe(draft)
  })

  test("Safari's IME Enter (keyCode 229) does not send after the composition ends", async () => {
    await render()

    const draft = "nh\u1eadp l\u1ec7nh"
    setTextareaValue(draft)
    const event = pressEnter({ keyCode: 229 })
    await settle()

    expect(sendMessage).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector("textarea")?.value).toBe(draft)
  })

  test("a touch keyboard keeps Enter for the newline and still sends by button", async () => {
    touch.current = true
    await render()

    setTextareaValue("first line")
    const event = pressEnter()
    await settle()

    expect(sendMessage).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(container.querySelector("textarea")?.value).toBe("first line")

    act(() => {
      findSendButton()?.click()
    })
    await settle()

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: "first line" }),
    )
  })

  test("Enter on an empty composer does not send", async () => {
    await render()

    pressEnter()
    await settle()

    expect(sendMessage).not.toHaveBeenCalled()
  })

  test("the composer starts two lines tall and grows with its content", async () => {
    await render()

    const textarea = container.querySelector("textarea")
    expect(textarea?.getAttribute("rows")).toBe("2")
    // Auto-grow comes from the textarea's own `field-sizing-content`; the panel
    // only caps the height, so a long draft scrolls instead of eating the chat.
    expect(textarea?.className).toContain("field-sizing-content")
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

  test("shows the trace error reason on a failed empty assistant reply", async () => {
    currentSessionView = {
      sessionId: "session-err",
      status: "failed",
      messages: [
        {
          id: "m-1",
          role: "user",
          content: "Do something",
          status: "completed",
          createdAt: new Date("2026-12-01T10:00:00Z"),
          trace: null,
        },
        {
          id: "m-2",
          role: "assistant",
          content: "",
          status: "failed",
          createdAt: new Date("2026-12-01T10:00:05Z"),
          trace: { errors: [{ message: "upstream timeout" }], steps: [] },
        },
      ],
      pendingActions: [],
    }

    await render("session-err")

    expect(container.textContent).toContain("No reply: upstream timeout")
  })

  test("shows step-limit guidance when a failed empty reply ran 12 steps", async () => {
    currentSessionView = {
      sessionId: "session-steps",
      status: "failed",
      messages: [
        {
          id: "m-1",
          role: "user",
          content: "Read doc and reply",
          status: "completed",
          createdAt: new Date("2026-12-01T10:00:00Z"),
          trace: null,
        },
        {
          id: "m-2",
          role: "assistant",
          content: "",
          status: "failed",
          createdAt: new Date("2026-12-01T10:00:05Z"),
          trace: {
            errors: [],
            steps: Array.from({ length: 12 }, (_, stepNumber) => ({
              stepNumber,
            })),
          },
        },
      ],
      pendingActions: [],
    }

    await render("session-steps")

    expect(container.textContent).toContain("reached the tool step limit")
  })
})
