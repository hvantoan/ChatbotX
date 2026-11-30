// @vitest-environment node

import { describe, expect, test, vi } from "vitest"
import {
  buildRouterPrompt,
  decideMasterAgentRoute,
  offTopicReply,
} from "../src/lib/master-agent/router"

const history = [
  { role: "user" as const, content: "tóm tắt cuộc họp Zoom K5" },
  { role: "assistant" as const, content: "Bạn muốn tôi làm gì với nó?" },
  { role: "user" as const, content: "tạo broadcast nhắc lịch 9h sáng mai" },
]

describe("decideMasterAgentRoute", () => {
  test.each([
    ["chat", { route: "chat" }],
    ["operate", { route: "operate", guideGroup: "flows-and-automation" }],
    ["off_topic", { route: "off_topic" }],
  ])("routes a %s answer through", async (_label, output) => {
    const classify = vi.fn().mockResolvedValue(output)

    const decision = await decideMasterAgentRoute({
      classify,
      history,
      context: null,
    })

    expect(decision.route).toBe(output.route)
    expect(decision.decidedBy).toBe("classify")
    if ("guideGroup" in output) {
      expect(decision.guideGroup).toBe(output.guideGroup)
    }
  })

  test("no classify model fails open to operate", async () => {
    const decision = await decideMasterAgentRoute({
      classify: null,
      history,
      context: null,
    })

    expect(decision).toEqual({
      route: "operate",
      guideGroup: null,
      decidedBy: "no_models",
    })
  })

  test("a timeout fails open to operate", async () => {
    const classify = vi.fn(
      () =>
        new Promise((_resolve) => {
          // Never resolves: the router's own timer must abandon it.
        }),
    )

    const decision = await decideMasterAgentRoute({
      classify,
      history,
      context: null,
      timeoutMs: 20,
    })

    expect(decision).toEqual({
      route: "operate",
      guideGroup: null,
      decidedBy: "failed",
    })
  })

  test("a thrown provider error fails open to operate", async () => {
    const classify = vi.fn().mockRejectedValue(new Error("provider down"))

    const decision = await decideMasterAgentRoute({
      classify,
      history,
      context: null,
    })

    expect(decision).toEqual({
      route: "operate",
      guideGroup: null,
      decidedBy: "failed",
    })
  })

  test("an unparsable answer fails open to operate", async () => {
    const classify = vi
      .fn()
      .mockResolvedValue({ route: "definitely-not-a-route" })

    const decision = await decideMasterAgentRoute({
      classify,
      history,
      context: null,
    })

    expect(decision).toEqual({
      route: "operate",
      guideGroup: null,
      decidedBy: "failed",
    })
  })

  test("the prompt carries recent history and the page hint, never resource data", () => {
    const prompt = buildRouterPrompt({
      history,
      context: { page: "flows", resource: "flow", id: "123" },
    })

    expect(prompt).toContain("Operator: tạo broadcast nhắc lịch 9h sáng mai")
    expect(prompt).toContain("Current page: flows flow#123")
    expect(prompt).not.toContain("{")
  })
})

describe("offTopicReply", () => {
  test("answers in the workspace language when we have wording for it", () => {
    expect(offTopicReply("vi")).toContain("workspace này")
  })

  test("falls back to English for an unknown language", () => {
    expect(offTopicReply("xx")).toContain("I can only help with operating")
    expect(offTopicReply(null)).toContain("I can only help with operating")
  })
})
