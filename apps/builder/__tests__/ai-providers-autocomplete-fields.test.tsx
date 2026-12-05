// @vitest-environment jsdom
import { openaiCompatiblePresetConfigs } from "@inboxos.io/ai"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  ModelFallbackListField,
  toModelFallbackEntries,
  toModelFallbackRows,
} from "@/features/ai-providers/components/model-fallback-list-field"
import { ModelPicker } from "@/features/ai-providers/components/model-picker"
import { OpenaiCompatibleModelFields } from "@/features/flows/react-flow/steps/ai-generate-text/components/openai-compatible-model-fields"
import type { IntegrationOpenaiCompatibleResource } from "@/features/integration-openai-compatible/schema/resource"

if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = () => {
    // no-op: jsdom lays nothing out
  }
}

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

const liveModels = {
  models: [
    { id: "gpt-4o", label: "GPT-4o" },
    { id: "gpt-4o-mini", label: "GPT-4o mini" },
  ],
}

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    aiProvidersAPIs: {
      listAiProviderModelsAPI: {
        queryOptions: () => ({
          queryKey: ["models"],
          queryFn: () => liveModels,
        }),
      },
    },
  },
}))

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: liveModels,
    isError: false,
    isFetching: false,
    isSuccess: true,
  }),
}))

const integrations: IntegrationOpenaiCompatibleResource[] = [
  {
    id: "int-openai",
    workspaceId: "ws-1",
    name: "OpenAI work",
    preset: "heroku",
    baseURL: "https://api.openai.com/v1",
    defaultModel: "claude-3-5-haiku",
    enabled: true,
    autoReply: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  },
]

vi.mock(
  "@/features/flows/react-flow/stores/flow-template-store-provider",
  () => ({
    useFlowTemplate: (selector: (state: unknown) => unknown) =>
      selector({ openaiCompatibleIntegrations: integrations }),
  }),
)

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

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function comboboxes(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="combobox"]')]
}

async function openCombobox(index: number) {
  const target = comboboxes()[index]
  if (!target) {
    throw new Error(`combobox ${index} not rendered`)
  }
  act(() => {
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    )
  })
  await flush()
}

function triggerTexts(): string[] {
  return comboboxes().map((element) => element.textContent?.trim() ?? "")
}

describe("ModelPicker", () => {
  test("keeps the stored model id in the text input and picks from the live list", async () => {
    const changes: string[] = []
    render(
      <ModelPicker
        onChange={(model) => changes.push(model)}
        source={{ provider: "openai" }}
        value="gpt-4o-mini"
        workspaceId="ws-1"
      />,
    )

    const input = container.querySelector<HTMLInputElement>("input")
    expect(input?.value).toBe("gpt-4o-mini")
    expect(triggerTexts()).toEqual(["GPT-4o mini"])

    await openCombobox(0)
    const item = document.querySelector<HTMLElement>(
      '[data-slot="command-item"][data-value="gpt-4o"]',
    )
    act(() => {
      item?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await flush()

    expect(changes).toEqual(["gpt-4o"])
  })
})

describe("ModelFallbackListField", () => {
  test("round-trips the stored provider/connection shape unchanged", () => {
    const stored = [
      { provider: "openai" as const, model: "gpt-4o" },
      {
        kind: "openaiCompatible" as const,
        integrationId: "int-openai",
        model: "gpt-4o-mini",
      },
    ]

    expect(toModelFallbackEntries(toModelFallbackRows(stored))).toEqual(stored)
  })
  test("shows the stored provider and connection on reopen", () => {
    const rows = [
      {
        key: "row-1",
        source: { provider: "openai" as const },
        model: "gpt-4o",
      },
      {
        key: "row-2",
        source: { integrationId: "int-openai" },
        model: "gpt-4o-mini",
      },
    ]
    render(
      <ModelFallbackListField
        description="fallback"
        integrations={integrations}
        label="Fallback"
        onChange={() => undefined}
        rows={rows}
        workspaceId="ws-1"
      />,
    )

    // Provider pickers (+ one model picker each) — the built-in provider row
    // shows its translated label, the integration row shows the connection name.
    expect(triggerTexts()).toEqual([
      "aiProviders.openai",
      "GPT-4o",
      "OpenAI work",
      "GPT-4o mini",
    ])
  })
})

describe("OpenaiCompatibleModelFields", () => {
  test("shows the stored integration and model on reopen", () => {
    const option = openaiCompatiblePresetConfigs.heroku.modelOptions?.[0]
    expect(option).toBeTruthy()

    function Harness() {
      const form = useForm({
        defaultValues: { integrationId: "int-openai", model: option?.value },
      })
      return (
        <FormProvider {...form}>
          <OpenaiCompatibleModelFields />
        </FormProvider>
      )
    }

    render(<Harness />)

    expect(triggerTexts()).toEqual(["OpenAI work", option?.label])
  })
})
