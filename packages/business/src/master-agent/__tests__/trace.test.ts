import { describe, expect, test } from "vitest"
import {
  buildMasterAgentTurnTrace,
  MASTER_AGENT_PROMPT_VERSION,
  MASTER_AGENT_TRACE_MAX_ROW_BYTES,
  MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
  type MasterAgentTurnTraceInput,
  scrubMasterAgentPayload,
} from "../trace"

const byteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length

const baseInput = (
  overrides: Partial<MasterAgentTurnTraceInput> = {},
): MasterAgentTurnTraceInput => ({
  route: { name: "operate", decidedBy: "classify" },
  model: "gpt-x",
  provider: "openai",
  messages: [{ role: "user", content: "nhắc lịch K5 lúc 20:00" }],
  steps: [],
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  durationMs: 1234,
  errors: [],
  ...overrides,
})

describe("buildMasterAgentTurnTrace", () => {
  test("keeps the turn's steps and tool calls in execution order", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [
          {
            stepNumber: 0,
            text: "",
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-1",
                toolName: "search_tools",
                args: { query: "broadcast" },
                result: { matches: [{ name: "broadcasts_schedule" }] },
              },
            ],
          },
          {
            stepNumber: 1,
            text: "",
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-2",
                toolName: "call_tool",
                args: { name: "broadcasts_schedule", arguments: { id: "b-1" } },
                error: "Error 404: broadcast not found",
              },
            ],
          },
          {
            stepNumber: 2,
            text: "Đã tạo lịch nhắc K5.",
            finishReason: "stop",
            toolCalls: [],
          },
        ],
      }),
    )

    expect(trace.systemPromptVersion).toBe(MASTER_AGENT_PROMPT_VERSION)
    expect(trace.route).toEqual({ name: "operate", decidedBy: "classify" })
    expect(trace.model).toBe("gpt-x")
    expect(trace.provider).toBe("openai")
    expect(trace.stepCount).toBe(3)
    expect(trace.durationMs).toBe(1234)
    expect(trace.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    })
    expect(trace.steps.map((step) => step.stepNumber)).toEqual([0, 1, 2])
    expect(trace.steps[0]?.toolCalls[0]).toMatchObject({
      toolCallId: "call-1",
      toolName: "search_tools",
      args: { query: "broadcast" },
    })
    expect(trace.steps[1]?.toolCalls[0]?.error).toContain("404")
    expect(trace.steps[2]?.text).toBe("Đã tạo lịch nhắc K5.")
    expect(trace.truncated).toBeUndefined()
  })

  test("scrubs credentials from arguments, results, errors, messages and usage", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        messages: [
          {
            role: "user",
            content:
              "key sk-abcdefghijklmnopqrstuvwx and Authorization: Bearer abcdefgh12345678",
          },
        ],
        steps: [
          {
            stepNumber: 0,
            text: "done",
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-1",
                toolName: "call_tool",
                args: {
                  headers: {
                    Authorization: "Bearer abcdefgh12345678",
                    cookie: "session=abcdef",
                    "x-api-key": "key-1234567890",
                  },
                  apiKey: "sk-abcdefghijklmnopqrstuvwx",
                  totalTokens: 42,
                },
                result: {
                  ok: true,
                  nested: { accessToken: "abcdefgh12345678", rows: 3 },
                },
                error:
                  "401 with ma_eyJhbGciOiJIUzI1NiJ9.eyJwdXJwb3NlIjoibWFzdGVyIn0.abcdefgh1234 and Bearer zzzzzzzz12345678",
              },
            ],
          },
        ],
        errors: [
          {
            provider: "openai",
            model: "gpt-x",
            message:
              "failed with jwt eyJhbGciOiJIUzI1NiJ9.eyJ3b3Jrc3BhY2VJZCI6IndzLTEifQ.abcdefgh1234",
          },
        ],
      }),
    )

    const serialized = JSON.stringify(trace)
    // No raw credential survives anywhere in the payload.
    for (const secret of [
      "abcdefgh12345678",
      "sk-abcdefghijklmnopqrstuvwx",
      "session=abcdef",
      "key-1234567890",
      "eyJhbGciOiJIUzI1NiJ9",
      "zzzzzzzz12345678",
    ]) {
      expect(serialized).not.toContain(secret)
    }
    // Credential-shaped keys are blanked, ordinary token counters are kept.
    const call = trace.steps[0]?.toolCalls[0]
    expect(call?.args).toMatchObject({
      headers: {
        Authorization: "[redacted]",
        cookie: "[redacted]",
        "x-api-key": "[redacted]",
      },
      apiKey: "[redacted]",
      totalTokens: 42,
    })
    expect(call?.result).toEqual({
      ok: true,
      nested: { accessToken: "[redacted]", rows: 3 },
    })
    expect(serialized).toContain("[redacted]")
    expect(trace.usage).toMatchObject({ totalTokens: 15 })
  })

  test("a stored trace stays strict for every auth scheme", () => {
    // A trace is nobody's reading material: prose filtering is a
    // model-facing concern only, so `main`'s strict rule stays here.
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        messages: [
          {
            role: "user",
            content: [
              "Basic troubleshooting",
              "Token expiration",
              "Bearer mysecretalphatoken",
              "Authorization: Basic secretword",
              "Basic dXNlcjpwYXNz",
              "Basic YWRtaW46cGFzcw==",
              "Bearer abcdefgh12345678",
              "Token ghp_12345678",
            ].join("\n"),
          },
        ],
        steps: [],
      }),
    )

    expect(trace.messages[0]?.content).not.toContain("mysecretalphatoken")
    expect(trace.messages[0]?.content).not.toContain("secretword")
    expect(trace.messages[0]?.content).not.toContain("dXNlcjpwYXNz")
    expect(trace.messages[0]?.content).not.toContain("YWRtaW46cGFzcw==")
    expect(trace.messages[0]?.content).not.toContain("abcdefgh12345678")
    expect(trace.messages[0]?.content).not.toContain("ghp_12345678")
    expect(trace.messages[0]?.content).toContain("[redacted]")
  })

  test("a model-facing payload redacts credentials but keeps prose", () => {
    const prose = [
      "Basic troubleshooting",
      "Basic TypeScript",
      "Basic Overview",
      "Basic configuration",
      "Token expiration",
    ]
    const payload = scrubMasterAgentPayload({
      chunks: prose.map((text) => ({ text })),
    })

    const serialized = JSON.stringify(payload)
    for (const text of prose) {
      expect(serialized).toContain(text)
    }
    // `Bearer` is the one scheme with no prose use: a bare one is always a
    // credential, alphabetic or not, so "Bearer authentication" is redacted.
    expect(
      JSON.stringify(scrubMasterAgentPayload("Bearer authentication")),
    ).not.toContain("authentication")
  })

  test("a model-facing payload redacts every real credential", () => {
    const payload = scrubMasterAgentPayload({
      standaloneBearer: "Bearer mysecretalphatoken",
      headerBasic: "Authorization: Basic secretword",
      encodedBasic: "Basic dXNlcjpwYXNz",
      paddedBasic: "Basic YWRtaW46cGFzcw==",
      providerToken: "Token ghp_12345678",
      numericBearer: "Bearer abcdefgh12345678",
      secretKey: { secret: "one-time-channel-secret" },
    })

    const serialized = JSON.stringify(payload)
    for (const secret of [
      "mysecretalphatoken",
      "secretword",
      "dXNlcjpwYXNz",
      "YWRtaW46cGFzcw==",
      "ghp_12345678",
      "abcdefgh12345678",
      "one-time-channel-secret",
    ]) {
      expect(serialized).not.toContain(secret)
    }
    expect(serialized).toContain("[redacted]")
  })

  test("caps one oversized tool result with the standard marker", () => {
    const oversized = "x".repeat(MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES * 2)
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [
          {
            stepNumber: 0,
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-big",
                toolName: "call_tool",
                args: {},
                result: { body: oversized },
              },
              {
                toolCallId: "call-small",
                toolName: "search_tools",
                args: {},
                result: { matches: [] },
              },
            ],
          },
        ],
      }),
    )

    const [big, small] = trace.steps[0]?.toolCalls ?? []
    const capped = String(big?.result)
    expect(capped).toContain("…[truncated, original ")
    expect(capped.endsWith(" bytes]")).toBe(true)
    expect(new TextEncoder().encode(capped).length).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
    )
    // The result of the other call is untouched, and the cut is counted.
    expect(small?.result).toEqual({ matches: [] })
    expect(trace.truncated).toEqual({
      toolResults: 1,
      arguments: 0,
      steps: 0,
      messages: 0,
    })
  })

  test("caps an oversized tool-call argument the same way", () => {
    const oversized = "a".repeat(MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES * 2)
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [
          {
            stepNumber: 0,
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-args",
                toolName: "call_tool",
                args: { body: oversized },
                result: { ok: true },
              },
            ],
          },
        ],
      }),
    )

    const call = trace.steps[0]?.toolCalls[0]
    const args = String(call?.args)
    expect(args).toContain("…[truncated, original ")
    expect(new TextEncoder().encode(args).length).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
    )
    expect(call?.result).toEqual({ ok: true })
    expect(trace.truncated).toEqual({
      toolResults: 0,
      arguments: 1,
      steps: 0,
      messages: 0,
    })
  })

  test("caps the whole row at 256 KiB by dropping steps from the end", () => {
    const stepPayload = "y".repeat(6000)
    const steps = Array.from({ length: 60 }, (_, index) => ({
      stepNumber: index,
      text: "",
      finishReason: "tool-calls",
      toolCalls: [
        {
          toolCallId: `call-${index}`,
          toolName: "call_tool",
          args: {},
          result: { body: stepPayload },
        },
      ],
    }))

    const trace = buildMasterAgentTurnTrace(baseInput({ steps }))

    expect(byteLength(trace)).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    expect(trace.stepCount).toBe(60)
    expect(trace.steps.length).toBeLessThan(60)
    expect(trace.steps.length).toBeGreaterThan(0)
    expect(trace.steps[0]?.stepNumber).toBe(0)
    expect(trace.truncated?.steps).toBe(60 - trace.steps.length)
    expect(trace.truncated?.originalBytes).toBeGreaterThan(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    // Steps are kept in order; the cut only removes the tail.
    expect(trace.steps.map((step) => step.stepNumber)).toEqual(
      Array.from({ length: trace.steps.length }, (_, index) => index),
    )
  })

  test("keeps the newest messages when the history alone exceeds the budget", () => {
    const messages = Array.from({ length: 80 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `message-${index} ${"z".repeat(4000)}`,
    }))

    const trace = buildMasterAgentTurnTrace(baseInput({ messages, steps: [] }))

    expect(byteLength(trace)).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    expect(trace.truncated?.messages).toBeGreaterThan(0)
    // The oldest messages are the ones that go.
    expect(trace.messages.at(-1)?.content).toContain("message-79")
    expect(trace.messages[0]?.content).not.toContain("message-0 ")
  })

  test("keeps a shortened copy when the only message alone exceeds the budget", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        messages: [
          {
            role: "user",
            content: "q".repeat(MASTER_AGENT_TRACE_MAX_ROW_BYTES + 1000),
          },
        ],
        steps: [],
      }),
    )

    expect(byteLength(trace)).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    expect(trace.messages).toHaveLength(1)
    expect(trace.messages[0]?.content).toContain("…[truncated, original ")
    // The content was cut inline, not the message dropped.
    expect(trace.truncated?.messages).toBe(0)
    expect(trace.truncated?.originalBytes).toBeGreaterThan(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
  })

  test("drops a huge provider usage blob rather than the whole trace", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        usage: { raw: { blob: "u".repeat(MASTER_AGENT_TRACE_MAX_ROW_BYTES) } },
        steps: [],
      }),
    )

    expect(byteLength(trace)).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    expect(trace.usage).toBeNull()
    expect(trace.messages).toHaveLength(0)
    expect(trace.truncated?.messages).toBe(1)
  })

  test("normalizes dates in arguments and omits a call's absent result", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [
          {
            stepNumber: 0,
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-none",
                toolName: "call_tool",
                args: { from: new Date("2026-12-02T10:00:00.000Z") },
              },
              {
                toolCallId: "call-bad-date",
                toolName: "call_tool",
                args: { from: new Date(Number.NaN) },
              },
            ],
          },
        ],
      }),
    )

    const calls = trace.steps[0]?.toolCalls ?? []
    expect(calls[0]?.args).toEqual({ from: "2026-12-02T10:00:00.000Z" })
    expect(calls[1]?.args).toEqual({ from: null })
    // A call that produced nothing yet carries no result key.
    expect(calls[0]?.result).toBeUndefined()
    expect(trace.truncated).toBeUndefined()
  })

  test("drops a huge error message instead of blowing the row budget", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        messages: [],
        steps: [],
        errors: [
          {
            provider: "openai",
            message: "e".repeat(MASTER_AGENT_TRACE_MAX_ROW_BYTES),
          },
        ],
      }),
    )

    expect(byteLength(trace)).toBeLessThanOrEqual(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
    expect(trace.errors).toEqual([])
    expect(trace.truncated?.originalBytes).toBeGreaterThan(
      MASTER_AGENT_TRACE_MAX_ROW_BYTES,
    )
  })

  test("stops walking a tool result deeper than the scrub depth", () => {
    let nested: unknown = { value: "leaf" }
    for (let index = 0; index < 20; index += 1) {
      nested = { child: nested }
    }

    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [
          {
            stepNumber: 0,
            finishReason: "tool-calls",
            toolCalls: [
              {
                toolCallId: "call-deep",
                toolName: "call_tool",
                args: {},
                result: nested,
              },
            ],
          },
        ],
      }),
    )

    expect(JSON.stringify(trace)).toContain("…[skipped, depth limit]")
  })

  test("a failed turn keeps its error and names the model that failed", () => {
    const trace = buildMasterAgentTurnTrace(
      baseInput({
        steps: [],
        route: null,
        model: null,
        provider: null,
        usage: null,
        errors: [
          { provider: "openai", model: "gpt-x", message: "rate limited" },
          { provider: "anthropic", model: "claude-y", message: "timeout" },
        ],
      }),
    )

    expect(trace.steps).toEqual([])
    expect(trace.stepCount).toBe(0)
    expect(trace.route).toBeNull()
    expect(trace.costUsd).toBeNull()
    expect(trace.errors).toEqual([
      { provider: "openai", model: "gpt-x", message: "rate limited" },
      { provider: "anthropic", model: "claude-y", message: "timeout" },
    ])
  })
})
