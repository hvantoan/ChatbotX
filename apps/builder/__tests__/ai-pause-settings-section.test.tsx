import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { orpc } from "@/lib/orpc/query"
import messages from "../messages/en.json"

/**
 * CB-72 — the AI pause settings screens.
 *
 * AC-01 (a workspace change reaches an inheriting channel and leaves an
 * overriding one alone) is asserted through the real query layer: the cards go
 * through `orpc.*.queryOptions()` and the invalidation of the `aiPause`
 * namespace, so the test proves both the write and the refetch, not a mock of
 * them.
 *
 * AC-04 (a deleted `workingHoursId` warns instead of rendering an empty
 * picker) rides on the same render, and AC-02's UI half asserts that a member
 * gets no write action at all.
 */

type Direction = "pause_during_hours" | "pause_outside_hours"
type DefaultMode = "running" | "paused"

type SettingsSnapshot = {
  staffReplyAutoPauseEnabled: boolean
  staffReplyAutoPauseMinutes: number
  workingHoursId: string | null
  scheduleDirection: Direction
  defaultMode: DefaultMode
}

type Overrides = {
  [Field in keyof SettingsSnapshot]: SettingsSnapshot[Field] | null
}

const SETTING_FIELDS = [
  "staffReplyAutoPauseEnabled",
  "staffReplyAutoPauseMinutes",
  "workingHoursId",
  "scheduleDirection",
  "defaultMode",
] as const satisfies readonly (keyof SettingsSnapshot)[]

const nullOverrides = (): Overrides => ({
  staffReplyAutoPauseEnabled: null,
  staffReplyAutoPauseMinutes: null,
  workingHoursId: null,
  scheduleDirection: null,
  defaultMode: null,
})

const store = vi.hoisted(() => ({
  workspace: {
    staffReplyAutoPauseEnabled: true,
    staffReplyAutoPauseMinutes: 30,
    // Not in the schedule list: the row was deleted, so the screen must warn.
    workingHoursId: "sched-deleted",
    scheduleDirection: "pause_during_hours",
    defaultMode: "running",
  } as {
    staffReplyAutoPauseEnabled: boolean
    staffReplyAutoPauseMinutes: number
    workingHoursId: string | null
    scheduleDirection: "pause_during_hours" | "pause_outside_hours"
    defaultMode: "running" | "paused"
  },
  channels: {} as Record<string, Overrides>,
  schedules: [{ id: "sched-1", name: "Support hours" }],
  inboxes: [
    { id: "inbox-inherit", name: "Inheriting channel", channel: "messenger" },
    { id: "inbox-override", name: "Overriding channel", channel: "whatsapp" },
  ],
  calls: [] as { procedure: string; input: unknown }[],
  killSwitch: {
    enabled: false,
    enabledAt: null as Date | null,
    enabledByUserId: null as string | null,
    reason: null as string | null,
  },
  members: [{ userId: "u-1", user: { name: "Ada Lovelace" } }],
}))

const resetChannelOverrides = () => {
  const empty = (): Overrides => ({
    staffReplyAutoPauseEnabled: null,
    staffReplyAutoPauseMinutes: null,
    workingHoursId: null,
    scheduleDirection: null,
    defaultMode: null,
  })
  store.channels = {
    "inbox-inherit": empty(),
    "inbox-override": {
      ...empty(),
      workingHoursId: "sched-1",
      defaultMode: "paused",
    },
  }
}

const effectiveFor = (inboxId: string) => {
  const hasRow = Boolean(store.channels[inboxId])
  const overrides = store.channels[inboxId] ?? nullOverrides()
  const settings: SettingsSnapshot = { ...store.workspace }
  const raw: Overrides = { ...nullOverrides() }
  for (const field of SETTING_FIELDS) {
    const value = overrides[field]
    if (value === null || value === undefined) {
      continue
    }
    // Each field keeps its own type, so the assignment is narrowed per field.
    if (field === "staffReplyAutoPauseEnabled") {
      settings.staffReplyAutoPauseEnabled = value as boolean
      raw.staffReplyAutoPauseEnabled = value as boolean
    } else if (field === "staffReplyAutoPauseMinutes") {
      settings.staffReplyAutoPauseMinutes = value as number
      raw.staffReplyAutoPauseMinutes = value as number
    } else if (field === "workingHoursId") {
      settings.workingHoursId = value as string
      raw.workingHoursId = value as string
    } else if (field === "scheduleDirection") {
      settings.scheduleDirection = value as Direction
      raw.scheduleDirection = value as Direction
    } else {
      settings.defaultMode = value as DefaultMode
      raw.defaultMode = value as DefaultMode
    }
  }
  return {
    settings,
    source: hasRow ? "channel" : "inherited",
    overrides: raw,
  }
}

vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    aiPauseAPIs: {
      getWorkspaceSettings: () => {
        store.calls.push({ procedure: "getWorkspaceSettings", input: null })
        return { settings: { ...store.workspace }, isConfigured: true }
      },
      setWorkspaceSettings: (input: Record<string, unknown>) => {
        store.calls.push({ procedure: "setWorkspaceSettings", input })
        const { workspaceId: _workspaceId, ...next } = input
        store.workspace = next as typeof store.workspace
        return { ...store.workspace }
      },
      getChannelSettings: (input: { inboxId: string }) => {
        store.calls.push({ procedure: "getChannelSettings", input })
        return effectiveFor(input.inboxId)
      },
      setChannelSettings: (input: {
        inboxId: string
        [key: string]: unknown
      }) => {
        store.calls.push({ procedure: "setChannelSettings", input })
        const row = store.channels[input.inboxId] ?? nullOverrides()
        const writable = row as unknown as Record<string, unknown>
        for (const field of SETTING_FIELDS) {
          if (field in input) {
            writable[field] = input[field]
          }
        }
        store.channels[input.inboxId] = row
        return effectiveFor(input.inboxId)
      },
      clearChannelSettings: (input: { inboxId: string }) => {
        store.calls.push({ procedure: "clearChannelSettings", input })
        store.channels[input.inboxId] = nullOverrides()
        return effectiveFor(input.inboxId)
      },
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
    inboxesAPI: {
      listAllInboxesAuthenticatedAPI: () => ({ data: store.inboxes }),
    },
    workingHoursAPI: {
      listWorkingHoursOptionsWorkspaceAuthAPI: () => ({
        data: store.schedules,
      }),
    },
    workspaceMembersAPI: {
      listWorkspaceMembersAuthenticatedAPI: () => ({
        data: store.members,
      }),
    },
  },
}))

vi.mock("@/lib/shared-request", () => ({ maxPerPage: 100 }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

// jsdom ships no PointerEvent constructor; the Switch's click handler
// re-dispatches one to drive its underlying input.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    constructor(type: string, params: MouseEventInit = {}) {
      super(type, params)
    }
  }
  Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
}

const { AiPauseWorkspaceSettingsCard } = await import(
  "../src/features/ai-pause/components/ai-pause-workspace-settings-card"
)
const { AiPauseChannelSettingsEditor } = await import(
  "../src/features/ai-pause/components/ai-pause-channel-settings-editor"
)
const { AiPauseChannelsTable } = await import(
  "../src/features/ai-pause/components/ai-pause-channels-table"
)
const { AiPauseKillSwitchCard } = await import(
  "../src/features/ai-pause/components/ai-pause-kill-switch-card"
)

const WORKSPACE_ID = "ws-1"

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

describe("AI pause settings screens", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  const render = (node: ReactNode) => {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider
            locale="en"
            messages={messages}
            timeZone="UTC"
          >
            {node}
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

  const submitForm = () =>
    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    // jsdom has no layout, and cmdk scrolls the active row into view.
    Element.prototype.scrollIntoView = vi.fn()
    store.calls = []
    store.workspace = {
      staffReplyAutoPauseEnabled: true,
      staffReplyAutoPauseMinutes: 30,
      workingHoursId: "sched-deleted",
      scheduleDirection: "pause_during_hours",
      defaultMode: "running",
    }
    store.schedules = [{ id: "sched-1", name: "Support hours" }]
    resetChannelOverrides()
    store.killSwitch = {
      enabled: false,
      enabledAt: null,
      enabledByUserId: null,
      reason: null,
    }
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    queryClient.clear()
  })

  test("AC-04 + AC-01: a deleted schedule warns, clearing it saves, and channels follow", async () => {
    render(<AiPauseWorkspaceSettingsCard canEdit workspaceId={WORKSPACE_ID} />)

    await waitForAssertion(() => {
      expect(container.textContent).toContain("Rules for the whole workspace")
    })

    // R4: the saved id is not in the list, so the screen says so instead of
    // rendering a picker that looks empty.
    await waitForAssertion(() => {
      expect(container.textContent).toContain("This schedule no longer exists")
    })
    expect(container.textContent).toContain("Clear the schedule")

    // Nothing changed yet, so there is nothing to save.
    expect(buttonByText("Save settings")?.disabled).toBe(true)

    const clearButton = buttonByText("Clear the schedule")
    expect(clearButton).toBeDefined()
    click(clearButton as Element)

    await waitForAssertion(() => {
      expect(container.textContent).not.toContain(
        "This schedule no longer exists",
      )
    })
    await waitForAssertion(() => {
      expect(buttonByText("Save settings")?.disabled).toBe(false)
    })

    submitForm()

    await waitForAssertion(() => {
      expect(
        store.calls.some((call) => call.procedure === "setWorkspaceSettings"),
      ).toBe(true)
    })

    const saved = store.calls.find(
      (call) => call.procedure === "setWorkspaceSettings",
    )
    expect(saved?.input).toMatchObject({
      workspaceId: WORKSPACE_ID,
      workingHoursId: null,
    })

    // The workspace answer the query layer now holds.
    const workspaceAnswer = await queryClient.fetchQuery(
      orpc.aiPauseAPIs.getWorkspaceSettings.queryOptions({
        input: { workspaceId: WORKSPACE_ID },
      }),
    )
    expect(workspaceAnswer.settings.workingHoursId).toBeNull()

    // A channel that inherits follows the new value…
    const inherited = await queryClient.fetchQuery(
      orpc.aiPauseAPIs.getChannelSettings.queryOptions({
        input: { workspaceId: WORKSPACE_ID, inboxId: "inbox-inherit" },
      }),
    )
    expect(inherited.settings.workingHoursId).toBeNull()

    // …and a channel that overrides the field keeps its own value.
    const overridden = await queryClient.fetchQuery(
      orpc.aiPauseAPIs.getChannelSettings.queryOptions({
        input: { workspaceId: WORKSPACE_ID, inboxId: "inbox-override" },
      }),
    )
    expect(overridden.settings.workingHoursId).toBe("sched-1")
    expect(overridden.overrides.workingHoursId).toBe("sched-1")
  })

  test("AC-02: a member gets no write action on any of the three controls", async () => {
    render(
      <div>
        <AiPauseKillSwitchCard canManage={false} workspaceId={WORKSPACE_ID} />
        <AiPauseWorkspaceSettingsCard
          canEdit={false}
          workspaceId={WORKSPACE_ID}
        />
        <AiPauseChannelsTable canEdit={false} workspaceId={WORKSPACE_ID} />
      </div>,
    )

    await waitForAssertion(() => {
      expect(container.textContent).toContain("Rules for the whole workspace")
    })

    // The kill switch is not rendered at all: its procedures are owner/admin
    // only, so a member never sees a control the API would refuse.
    expect(container.textContent).not.toContain("Emergency stop")
    expect(buttonByText("Stop all AI agents")).toBeUndefined()

    // The settings are readable but every write is disabled.
    expect(buttonByText("Save settings")?.disabled).toBe(true)
    expect(buttonByText("Save channel settings")).toBeUndefined()
    expect(buttonByText("Reset all fields to inherit")).toBeUndefined()
    expect(buttonByText("Customize")).toBeUndefined()

    // Nothing reached the write procedures.
    expect(
      store.calls.some((call) =>
        [
          "setWorkspaceSettings",
          "setChannelSettings",
          "clearChannelSettings",
          "enableKillSwitch",
          "disableKillSwitch",
        ].includes(call.procedure),
      ),
    ).toBe(false)
  })

  test("the channel list shows which channels follow the workspace rules", async () => {
    render(<AiPauseChannelsTable canEdit workspaceId={WORKSPACE_ID} />)

    await waitForAssertion(() => {
      expect(container.textContent).toContain("Inheriting channel")
    })
    expect(container.textContent).toContain("Overriding channel")
    await waitForAssertion(() => {
      expect(container.textContent).toContain("Follows the workspace rules")
    })
    // The overriding channel sets workingHoursId and defaultMode.
    expect(container.textContent).toContain("2 own values")

    const customize = Array.from(container.querySelectorAll("button")).filter(
      (candidate) => candidate.textContent?.trim() === "Customize",
    )
    expect(customize).toHaveLength(2)
    click(customize[1] as Element)

    await waitForAssertion(() => {
      expect(document.body.textContent).toContain(
        "AI pause for Overriding channel",
      )
    })
    await waitForAssertion(() => {
      expect(buttonByText("Save channel settings")).toBeDefined()
    })
  })

  test("R2: the channel editor marks each field inherited or overridden", async () => {
    render(
      <AiPauseChannelSettingsEditor
        canEdit
        inboxId="inbox-override"
        workspaceId={WORKSPACE_ID}
      />,
    )

    await waitForAssertion(() => {
      expect(
        store.calls.some((call) => call.procedure === "getChannelSettings"),
      ).toBe(true)
    })
    await waitForAssertion(() => {
      expect(container.textContent).toContain("Overridden")
    })
    expect(container.textContent).toContain("Inherited")
  })

  test("a per-field reset still writes null for that override", async () => {
    render(
      <AiPauseChannelSettingsEditor
        canEdit
        inboxId="inbox-override"
        workspaceId={WORKSPACE_ID}
      />,
    )

    await waitForAssertion(() => {
      expect(buttonByText("Save channel settings")).toBeDefined()
    })

    const resetButtons = Array.from(
      container.querySelectorAll("button"),
    ).filter(
      (candidate) => candidate.textContent?.trim() === "Reset to inherit",
    )
    expect(resetButtons).toHaveLength(2)
    click(resetButtons[0] as Element)

    await waitForAssertion(() => {
      expect(container.textContent).toContain("Will inherit when you save")
    })
    submitForm()

    await waitForAssertion(() => {
      expect(
        store.calls.some((call) => call.procedure === "setChannelSettings"),
      ).toBe(true)
    })
    const saved = store.calls.find(
      (call) => call.procedure === "setChannelSettings",
    )
    expect(saved?.input).toMatchObject({
      inboxId: "inbox-override",
      workingHoursId: null,
    })
    expect(saved?.input).not.toHaveProperty("defaultMode")
  })

  test("workspace refetches do not turn untouched inherited values into overrides", async () => {
    render(
      <AiPauseChannelSettingsEditor
        canEdit
        inboxId="inbox-inherit"
        workspaceId={WORKSPACE_ID}
      />,
    )

    await waitForAssertion(() => {
      expect(buttonByText("Save channel settings")).toBeDefined()
    })

    store.workspace = {
      ...store.workspace,
      defaultMode: "paused",
      staffReplyAutoPauseMinutes: 45,
    }
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() })
    })
    await waitForAssertion(() => {
      expect(
        Array.from(container.querySelectorAll("input")).some(
          (input) => input.value === "45",
        ),
      ).toBe(true)
    })

    const staffReplySwitch = container.querySelector('[role="switch"]')
    expect(staffReplySwitch).not.toBeNull()
    click(staffReplySwitch as Element)

    await waitForAssertion(() => {
      expect(buttonByText("Save channel settings")?.disabled).toBe(false)
    })
    submitForm()

    await waitForAssertion(() => {
      expect(
        store.calls.some((call) => call.procedure === "setChannelSettings"),
      ).toBe(true)
    })
    const saved = store.calls.find(
      (call) => call.procedure === "setChannelSettings",
    )
    expect(saved?.input).toMatchObject({
      inboxId: "inbox-inherit",
      staffReplyAutoPauseEnabled: false,
    })
    expect(saved?.input).not.toHaveProperty("staffReplyAutoPauseMinutes")
    expect(saved?.input).not.toHaveProperty("defaultMode")
  })

  test("option cards keep unique ids when the channel dialog opens over the workspace form", async () => {
    render(
      <div>
        <AiPauseWorkspaceSettingsCard canEdit workspaceId={WORKSPACE_ID} />
        <AiPauseChannelSettingsEditor
          canEdit
          inboxId="inbox-inherit"
          workspaceId={WORKSPACE_ID}
        />
      </div>,
    )

    await waitForAssertion(() => {
      expect(buttonByText("Save channel settings")).toBeDefined()
    })
    const radioIds = Array.from(
      container.querySelectorAll('[role="radio"][id], input[type="radio"][id]'),
    ).map((radio) => radio.id)
    expect(radioIds.length).toBeGreaterThan(0)
    expect(new Set(radioIds).size).toBe(radioIds.length)
  })

  test("the pause length, steppers included, is locked while the rule is off", async () => {
    store.workspace = { ...store.workspace, staffReplyAutoPauseEnabled: false }
    render(<AiPauseWorkspaceSettingsCard canEdit workspaceId={WORKSPACE_ID} />)

    await waitForAssertion(() => {
      expect(
        container.querySelector('button[aria-label="Increase value"]'),
      ).not.toBeNull()
    })
    await waitForAssertion(() => {
      expect(
        (
          container.querySelector(
            'button[aria-label="Increase value"]',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(true)
    })
    expect(
      (
        container.querySelector(
          'button[aria-label="Decrease value"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
  })

  test("the emergency stop asks for a reason in a dialog before stopping", async () => {
    render(<AiPauseKillSwitchCard canManage workspaceId={WORKSPACE_ID} />)

    await waitForAssertion(() => {
      expect(container.textContent).toContain("The AI may reply")
    })
    await waitForAssertion(() => {
      expect(buttonByText("Emergency stop")?.disabled).toBe(false)
    })
    // Nothing is written by opening the dialog.
    click(buttonByText("Emergency stop") as Element)
    await waitForAssertion(() => {
      expect(buttonByText("Stop all AI agents")).toBeDefined()
    })
    expect(
      store.calls.some((call) => call.procedure === "enableKillSwitch"),
    ).toBe(false)

    click(buttonByText("Stop all AI agents") as Element)
    await waitForAssertion(() => {
      expect(
        store.calls.some((call) => call.procedure === "enableKillSwitch"),
      ).toBe(true)
    })
    await waitForAssertion(() => {
      expect(container.textContent).toContain(
        "The AI is stopped for this whole workspace",
      )
    })
  })
})
