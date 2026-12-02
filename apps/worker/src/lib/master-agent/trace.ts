import type { MasterAgentTurnTraceStepInput } from "@inboxos.io/business"
import type { StepResult, ToolSet } from "ai"

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Turns an AI SDK run into the trace's step list: the order the model took,
 * each step's text and finish reason, and every tool call with the result (or
 * the error) the step produced. Failures are `tool-error` content parts —
 * they never appear in `toolResults` — so both are read from the step content.
 *
 * The trace builder in the business package scrubs credentials and caps sizes
 * afterwards; this function only shapes the run.
 */
export const toTraceSteps = <TOOLS extends ToolSet>(
  steps: readonly StepResult<TOOLS>[] | undefined,
): MasterAgentTurnTraceStepInput[] =>
  (steps ?? []).map((step, index) => {
    const outcomes = new Map<string, { result?: unknown; error?: string }>()
    for (const part of step.content) {
      if (part.type === "tool-result") {
        outcomes.set(part.toolCallId, { result: part.output })
      } else if (part.type === "tool-error") {
        outcomes.set(part.toolCallId, { error: errorMessage(part.error) })
      }
    }
    return {
      stepNumber: step.stepNumber ?? index,
      text: step.text,
      finishReason: String(step.finishReason ?? ""),
      toolCalls: step.toolCalls.map((call) => ({
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        args: call.input,
        ...(outcomes.get(call.toolCallId) ?? {}),
      })),
    }
  })
