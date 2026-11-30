import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const { useQueryMock } = vi.hoisted(() => ({ useQueryMock: vi.fn() }))

vi.mock("@tanstack/react-query", () => ({ useQuery: useQueryMock }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiProvidersAPIs: {
      listAiProviderModelsAPI: {
        queryOptions: () => ({ queryKey: ["ai-models"] }),
      },
    },
  },
}))

const { ModelPicker } = await import(
  "../src/features/ai-providers/components/model-picker"
)

const renderPicker = (root: Root, onChange = vi.fn()) => {
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ModelPicker
          onChange={onChange}
          source={{ provider: "openai" }}
          value="gpt-5"
          workspaceId="ws-1"
        />
      </NextIntlClientProvider>,
    )
  })
  return onChange
}

describe("ModelPicker", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    useQueryMock.mockReturnValue({
      data: undefined,
      isError: false,
      isFetching: false,
      isSuccess: false,
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("keeps the model id editable before anything is checked", () => {
    renderPicker(root)

    const input = container.querySelector("input")
    expect(input?.value).toBe("gpt-5")
    expect(container.textContent).toContain("Check")
    expect(container.textContent).not.toContain("Could not load")
  })

  test("a failed listing explains itself and leaves the input usable", () => {
    useQueryMock.mockReturnValue({
      data: undefined,
      isError: true,
      isFetching: false,
      isSuccess: false,
    })

    renderPicker(root)

    expect(container.textContent).toContain(
      "Could not load this provider's models. Type the model id instead.",
    )
    expect(container.querySelector("input")?.disabled).toBe(false)
  })

  test("a successful listing offers the provider's models", () => {
    useQueryMock.mockReturnValue({
      data: {
        models: [{ id: "gpt-5" }, { id: "gpt-5-mini", label: "GPT-5 mini" }],
        manualAllowed: true,
      },
      isError: false,
      isFetching: false,
      isSuccess: true,
    })

    renderPicker(root)

    // The dropdown's trigger is labelled for assistive tech even when the
    // selected model is already in the list (shown as its value).
    expect(
      container.querySelector('[aria-label="Pick a model"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain("Refresh")
    expect(container.querySelector("input")?.value).toBe("gpt-5")
  })

  test("an empty listing points at the manual input", () => {
    useQueryMock.mockReturnValue({
      data: { models: [], manualAllowed: true },
      isError: false,
      isFetching: false,
      isSuccess: true,
    })

    renderPicker(root)

    expect(container.textContent).toContain(
      "The provider listed no models. Type the model id instead.",
    )
  })
})
