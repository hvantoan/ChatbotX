// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  ModelFallbackListField,
  type ModelFallbackRow,
} from "../src/features/ai-providers/components/model-fallback-list-field"

// CB-80: the list warns when a single model leaves the bot with no backup.

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@inboxos.io/ui/components/form/autocomplete", () => ({
  Autocomplete: () => <div data-testid="provider-picker" />,
}))

vi.mock("@inboxos.io/ui/components/ui/button", () => ({
  Button: ({
    children,
    ...props
  }: {
    children?: ReactNode
    [key: string]: unknown
  }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}))

// The real picker talks to the model-listing API; this test is about the hint.
vi.mock("../src/features/ai-providers/components/model-picker", () => ({
  ModelPicker: () => <div data-testid="model-picker" />,
}))

const HINT_KEY = "models.singleModelHint"

const row = (key: string, model: string): ModelFallbackRow => ({
  key,
  source: { provider: "openai" },
  model,
})

describe("ModelFallbackListField — single-model hint", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const renderField = (rows: ModelFallbackRow[]) => {
    act(() => {
      root.render(
        <ModelFallbackListField
          description="desc"
          integrations={[]}
          label="LLM models"
          onChange={() => undefined}
          rows={rows}
          workspaceId="ws-1"
        />,
      )
    })
  }

  test("warns that a single model leaves no backup", () => {
    renderField([row("row-1", "gpt-4o")])

    expect(container.textContent).toContain(HINT_KEY)
  })

  test("stays quiet with two models configured", () => {
    renderField([row("row-1", "gpt-4o"), row("row-2", "gpt-4.1")])

    expect(container.textContent).not.toContain(HINT_KEY)
  })

  test("stays quiet when the list is empty", () => {
    renderField([])

    expect(container.textContent).not.toContain(HINT_KEY)
  })
})
