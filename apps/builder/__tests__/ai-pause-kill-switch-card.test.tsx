import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { orpc } from "@/lib/orpc/query"
import messages from "../messages/en.json"

/**
 * CB-72 AC-03 — the workspace kill switch.
 *
 * Enabling with a reason must show who/when/why right away (the answer is
 * written into the query cache from the write itself, then the `aiPause`
 * namespace is invalidated so the inbox badge refetches), disabling asks first,
 * and the cleared answer leaves no actor, time or reason behind.
 */

const store = vi.hoisted(() => ({
  killSwitch: {
    enabled: false,
    enabledAt: null as Date | null,
    enabledByUserId: null as string | null,
    reason: null as string | null,
  },
  calls: [] as { procedure: string; input: unknown }[],
}))

vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    aiPauseAPIs: {
      getKillSwitch: () => ({ ...store.killSwitch }),
      enableKillSwitch: (input: { reason?: string }) => {
        store.calls.push({ procedure: "enableKillSwitch", input })
        store.killSwitch = {
          enabled: true,
          enabledAt: new Date("2026-12-09T03:00:00Z"),
          enabledByUserId: "u-1",
          reason: input.reason ?? null,
        }
        return { ...store.killSwitch }
      },
      disableKillSwitch: () => {
        store.calls.push({ procedure: "disableKillSwitch", input: null })
        store.killSwitch = {
          enabled: false,
          enabledAt: null,
          enabledByUserId: null,
          reason: null,
        }
        return { ...store.killSwitch }
      },
    },
    workspaceMembersAPI: {
      listWorkspaceMembersAuthenticatedAPI: () => ({
        data: [{ userId: "u-1", user: { name: "Ada Lovelace" } }],
      }),
    },
  },
}))

vi.mock("@/lib/shared-request", () => ({ maxPerPage: 100 }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const { AiPauseKillSwitchCard } = await import(
  "../src/features/ai-pause/components/ai-pause-kill-switch-card"
)

const WORKSPACE_ID = "ws-1"
const REASON = "Checking a reply that went out wrong"

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function waitForAssertion(assertion: () => void, timeoutMs = 3000) {
  const started = Date.now()
  for (;;) {
    try {
      assertion()
      return
    } catch (error) {
      if (Date.now() - started > timeoutMs) {
        throw error
      }
      await flush()
    }
  }
}

describe("AiPauseKillSwitchCard", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  let invalidateSpy: ReturnType<typeof vi.spyOn>

  const render = (canManage: boolean) => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            <AiPauseKillSwitchCard
              canManage={canManage}
              workspaceId={WORKSPACE_ID}
            />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
  }

  const buttonByText = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    )

  const click = (element: Element) =>
    act(() => {
      element.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
    })

  const typeReason = (value: string) => {
    // The reason field lives in the portalled stop dialog.
    const textarea = document.body.querySelector("textarea")
    if (!textarea) {
      throw new Error("the reason field is not rendered")
    }
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(textarea, value)
      textarea.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  const submit = () =>
    act(() => {
      document.body
        .querySelector('[role="alertdialog"] form')
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    store.calls = []
    store.killSwitch = {
      enabled: false,
      enabledAt: null,
      enabledByUserId: null,
      reason: null,
    }
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")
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
    queryClient.clear()
  })

  test("enabling with a reason shows who/when/why, disabling clears it", async () => {
    render(true)

    // The card shows the state and one stop button; the reason is asked in a
    // dialog, and opening it writes nothing.
    await waitForAssertion(() => {
      expect(buttonByText("Emergency stop")?.disabled).toBe(false)
    })
    click(buttonByText("Emergency stop") as Element)
    await waitForAssertion(() => {
      expect(buttonByText("Stop all AI agents")).toBeDefined()
    })
    expect(
      store.calls.some((call) => call.procedure === "enableKillSwitch"),
    ).toBe(false)

    typeReason(REASON)
    submit()

    await waitForAssertion(() => {
      expect(store.killSwitch.enabled).toBe(true)
    })
    expect(
      store.calls.find((call) => call.procedure === "enableKillSwitch"),
    ).toMatchObject({ input: { workspaceId: WORKSPACE_ID, reason: REASON } })

    // Who/when/why is on screen right after the write, without waiting for the
    // invalidated refetch.
    await waitForAssertion(() => {
      expect(container.textContent).toContain("Turned off by Ada Lovelace")
    })
    expect(container.textContent).toContain(`Reason: ${REASON}`)
    expect(container.textContent).toContain(
      "The AI is stopped for this whole workspace",
    )

    // The namespace the inbox badge lives in was invalidated, so the badge
    // reflects the switch without a reload.
    expect(invalidateSpy).toHaveBeenCalled()
    expect(
      invalidateSpy.mock.calls.some(
        (call: unknown[]) =>
          JSON.stringify((call[0] as { queryKey?: unknown }).queryKey) ===
          JSON.stringify(orpc.aiPauseAPIs.key()),
      ),
    ).toBe(true)

    // Disabling confirms first: the click only opens the dialog.
    const disableButton = buttonByText("Turn the AI back on")
    expect(disableButton).toBeDefined()
    click(disableButton as Element)
    await flush()

    expect(
      store.calls.some((call) => call.procedure === "disableKillSwitch"),
    ).toBe(false)
    // The dialog is portalled outside the card.
    expect(document.body.textContent).toContain("Turn the AI back on?")

    const confirmButton = buttonByText("Turn it back on")
    expect(confirmButton).toBeDefined()
    click(confirmButton as Element)

    await waitForAssertion(() => {
      expect(store.killSwitch).toEqual({
        enabled: false,
        enabledAt: null,
        enabledByUserId: null,
        reason: null,
      })
    })

    // The cleared answer: no actor, time or reason is left on the card.
    await waitForAssertion(() => {
      expect(container.textContent).not.toContain("Turned off by")
    })
    expect(container.textContent).not.toContain("Reason:")
    expect(buttonByText("Emergency stop")).toBeDefined()
  })

  test("a member does not see the switch at all", async () => {
    render(false)
    await flush()

    expect(container.textContent).toBe("")
    expect(store.calls).toHaveLength(0)
  })
})
