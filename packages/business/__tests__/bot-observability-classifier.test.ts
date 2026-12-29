import { describe, expect, it } from "vitest"
import {
  classifyBotMessageEvent,
  classifyMasterAgentTurn,
  computePercentile,
} from "../src/bot-observability/classifier"

describe("classifyBotMessageEvent", () => {
  it("classifies technical fallback reasons as error", () => {
    for (const reason of [
      "handler_error_to_fallback",
      "ai_stream_error",
      "ai_all_retries_failed",
      "global_router_provider_failed",
      "global_router_destination_failed",
      "global_router_fallback_failed",
      "global_router_config_invalid",
    ]) {
      expect(
        classifyBotMessageEvent({
          result: "fallback",
          fallbackReason: reason,
        }),
      ).toEqual({ status: "error", reason })
    }
  })

  it("classifies operational skips separately from technical errors", () => {
    for (const reason of [
      "ai_paused",
      "no_ai_agent",
      "no_intent_match",
      "low_confidence",
      "route_guard_blocked",
      "no_content",
      "not_from_contact",
      "button_not_found",
      "unsupported_message_type",
      "global_router_no_route",
      "global_router_threshold_unmet",
      "global_router_destination_unavailable",
    ]) {
      expect(
        classifyBotMessageEvent({
          result: "fallback",
          fallbackReason: reason,
        }),
      ).toEqual({ status: "skipped", reason })
    }
  })

  it("treats plain success as success", () => {
    expect(
      classifyBotMessageEvent({
        result: "success",
        hasResponse: true,
        fallbackReason: null,
      }),
    ).toEqual({ status: "success", reason: null })
  })

  it("treats unknown fallback without technical reason as skipped", () => {
    expect(
      classifyBotMessageEvent({
        result: "fallback",
        hasResponse: false,
        fallbackReason: null,
      }),
    ).toEqual({ status: "skipped", reason: "fallback" })
  })

  it("treats no-response event without result as skipped", () => {
    expect(
      classifyBotMessageEvent({
        result: null,
        hasResponse: false,
        fallbackReason: null,
      }),
    ).toEqual({ status: "skipped", reason: "no_response" })
  })
})

describe("classifyMasterAgentTurn", () => {
  it("marks turn with errors and assistant output as recovered", () => {
    expect(
      classifyMasterAgentTurn({
        errors: [{ provider: "openaiCompatible", message: "timeout" }],
        messageStatus: "completed",
        hasAssistantOutput: true,
      }),
    ).toEqual({ status: "recovered", reason: "master_agent_recovered" })
  })

  it("marks failed message or error without output as error", () => {
    expect(
      classifyMasterAgentTurn({
        errors: [],
        messageStatus: "failed",
        hasAssistantOutput: false,
      }),
    ).toEqual({ status: "error", reason: "master_agent_failed" })

    expect(
      classifyMasterAgentTurn({
        errors: [{ message: "boom" }],
        messageStatus: "completed",
        hasAssistantOutput: false,
      }),
    ).toEqual({ status: "error", reason: "master_agent_error" })
  })

  it("marks clean turn as success", () => {
    expect(
      classifyMasterAgentTurn({
        errors: [],
        messageStatus: "completed",
        hasAssistantOutput: true,
      }),
    ).toEqual({ status: "success", reason: null })
  })
})

describe("computePercentile", () => {
  it("returns null for empty array", () => {
    expect(computePercentile([], 0.95)).toBeNull()
  })

  it("computes nearest-rank p95 correctly", () => {
    const values = Array.from({ length: 20 }, (_, i) => (i + 1) * 100)
    expect(computePercentile(values, 0.95)).toBe(1900)
    expect(computePercentile([500, 100, 900], 0.5)).toBe(500)
  })
})
