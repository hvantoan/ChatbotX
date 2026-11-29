import type { AIAgentProviderModels } from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import { resolveModelList } from "../resolve-models"

const openai = (model: string) => ({ provider: "openai" as const, model })
const workspaceLlm: AIAgentProviderModels = [openai("workspace-llm")]
const workspaceClassify: AIAgentProviderModels = [openai("workspace-classify")]
const agentModels: AIAgentProviderModels = [openai("agent-own")]

const defaults = {
  llmModels: workspaceLlm,
  classifyModels: workspaceClassify,
}

describe("resolveModelList", () => {
  test("an override wins over both the workspace default and the fallback", () => {
    expect(
      resolveModelList({
        kind: "llm",
        override: [openai("override")],
        defaults,
        fallback: agentModels,
      }),
    ).toEqual([openai("override")])
  })

  test("each kind reads its own workspace default", () => {
    expect(resolveModelList({ kind: "llm", defaults })).toEqual(workspaceLlm)
    expect(resolveModelList({ kind: "classify", defaults })).toEqual(
      workspaceClassify,
    )
  })

  test("the caller's fallback is used only when nothing else resolves", () => {
    expect(
      resolveModelList({
        kind: "classify",
        override: [],
        defaults: { classifyModels: [], llmModels: workspaceLlm },
        fallback: agentModels,
      }),
    ).toEqual(agentModels)
  })

  test("no defaults and no fallback resolve to an empty list, not an error", () => {
    expect(resolveModelList({ kind: "llm" })).toEqual([])
  })

  test("an llm default never answers a classify lookup", () => {
    expect(
      resolveModelList({
        kind: "classify",
        defaults: { classifyModels: [], llmModels: workspaceLlm },
      }),
    ).toEqual([])
  })
})
