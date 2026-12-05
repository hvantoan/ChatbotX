// @vitest-environment jsdom

import { Autocomplete } from "@inboxos.io/ui/components/form/autocomplete"
import { ComboboxField } from "@inboxos.io/ui/components/form/combobox-field"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

// cmdk-base scrolls the active option into view from a rAF; jsdom has no
// `scrollIntoView`, so the callback throws after the test that opened the list.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => {
    // no-op: jsdom lays nothing out
  }
}

const models = [
  { label: "gpt-5", value: "gpt-5" },
  { label: "gpt-5-mini", value: "gpt-5-mini" },
  { label: "gpt-4.1", value: "gpt-4.1" },
]

// A display label that shares no token with the stored value: filtering has to
// match the label, not just the value, or a connection/model name is unfindable.
const labelledModels = [
  { label: "Claude Sonnet", value: "claude-3-5" },
  { label: "Opus preview", value: "claude-3-opus", disabled: true },
]

function ComboboxForm({
  defaultValue = "",
  disabled,
}: {
  defaultValue?: string
  disabled?: boolean
}) {
  const form = useForm<{ model: string }>({
    defaultValues: { model: defaultValue },
  })

  return (
    <FormProvider {...form}>
      <ComboboxField
        disabled={disabled}
        emptyText="No record found."
        label="Model"
        name="model"
        options={models}
        placeholder="Please select"
        searchPlaceholder="Search..."
      />
      <output data-testid="value">{form.watch("model")}</output>
    </FormProvider>
  )
}

let container: HTMLDivElement
let root: Root | null = null

beforeEach(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
})

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
    root = null
  }
  container.remove()
  document.body.innerHTML = ""
})

function render(element: React.ReactElement) {
  act(() => {
    root = createRoot(container)
    root.render(element)
  })
}

function trigger(): HTMLElement {
  const element = container.querySelector<HTMLElement>('[role="combobox"]')
  if (!element) {
    throw new Error("combobox trigger not rendered")
  }
  return element
}

function searchInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('[data-slot="command-input"]')
}

function optionLabels(): string[] {
  return [...document.querySelectorAll('[data-slot="command-item"]')].map(
    (item) => item.textContent?.trim() ?? "",
  )
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function open() {
  act(() => {
    trigger().dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  await flush()
}

async function type(value: string) {
  const input = searchInput()
  if (!input) {
    throw new Error("command input not rendered")
  }
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await flush()
}

async function press(key: string) {
  const target = searchInput() ?? trigger()
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
    )
  })
  await flush()
}

function formValue(): string {
  return container.querySelector('[data-testid="value"]')?.textContent ?? ""
}

describe("ComboboxField", () => {
  test("renders the stored value's label instead of its raw id", () => {
    render(<ComboboxForm defaultValue="gpt-5-mini" />)

    expect(trigger().textContent).toContain("gpt-5-mini")
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
  })

  test("filters options by keyword and selects one with the keyboard", async () => {
    render(<ComboboxForm />)

    await open()
    expect(searchInput()).not.toBeNull()
    expect(optionLabels().some((label) => label.includes("gpt-4.1"))).toBe(true)

    await type("mini")
    expect(optionLabels().some((label) => label.includes("gpt-4.1"))).toBe(
      false,
    )
    expect(optionLabels().some((label) => label.includes("gpt-5-mini"))).toBe(
      true,
    )

    await press("ArrowDown")
    await press("Enter")

    expect(formValue()).toBe("gpt-5-mini")
  })

  test("shows the empty message when no option matches", async () => {
    render(<ComboboxForm />)
    await open()
    await type("claude")

    const empty = document.querySelector('[data-slot="command-empty"]')
    expect(empty?.textContent).toContain("No record found.")
  })

  test("does not open while disabled", async () => {
    render(<ComboboxForm disabled />)
    await open()
    expect(searchInput()).toBeNull()
  })
})

describe("Autocomplete", () => {
  test("writes the picked value through onValueChange", async () => {
    const picked: string[] = []
    render(
      <Autocomplete
        ariaLabel="Pick a model"
        onValueChange={(value) => picked.push(value)}
        options={models}
        placeholder="Pick a model"
        value=""
      />,
    )

    await open()
    await type("4.1")
    await press("ArrowDown")
    await press("Enter")

    expect(picked).toEqual(["gpt-4.1"])
  })

  test("filters by the display label and skips disabled options", async () => {
    const picked: string[] = []
    render(
      <Autocomplete
        ariaLabel="Pick a model"
        onValueChange={(value) => picked.push(value)}
        options={labelledModels}
        value=""
      />,
    )

    await open()
    await type("sonnet")
    expect(optionLabels()).toEqual(["Claude Sonnet"])

    await press("ArrowDown")
    await press("Enter")
    expect(picked).toEqual(["claude-3-5"])

    // The disabled row is filtered in but cannot be picked.
    await open()
    await type("preview")
    expect(optionLabels()).toEqual(["Opus preview"])
    await press("ArrowDown")
    await press("Enter")
    expect(picked).toEqual(["claude-3-5"])
  })
})
