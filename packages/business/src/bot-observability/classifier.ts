import { z } from "zod"

export const botLogStatusSchema = z.enum([
  "error",
  "recovered",
  "skipped",
  "success",
])
export type BotLogStatus = z.infer<typeof botLogStatusSchema>

export const botLogSourceSchema = z.enum(["customer", "master"])
export type BotLogSource = z.infer<typeof botLogSourceSchema>

export const botLogsTimeWindowSchema = z.enum(["24h", "7d", "30d"])
export type BotLogsTimeWindow = z.infer<typeof botLogsTimeWindowSchema>

export const TECHNICAL_ERROR_FALLBACK_REASONS: ReadonlySet<string> = new Set([
  "handler_error_to_fallback",
  "ai_stream_error",
  "ai_all_retries_failed",
  "global_router_provider_failed",
  "global_router_destination_failed",
  "global_router_fallback_failed",
  "global_router_config_invalid",
])

export const OPERATIONAL_SKIP_FALLBACK_REASONS: ReadonlySet<string> = new Set([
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
])

/**
 * Chuẩn hoá kết quả của một sự kiện trả lời khách (`AnalyticsBotMessageEvent`)
 * thành 4 trạng thái vận hành dùng chung cho cả CB-85 và CB-84.
 */
export function classifyBotMessageEvent(input: {
  result?: string | null
  hasResponse?: boolean | null
  fallbackReason?: string | null
}): { status: BotLogStatus; reason: string | null } {
  const reason = input.fallbackReason?.trim() || null

  if (reason && TECHNICAL_ERROR_FALLBACK_REASONS.has(reason)) {
    return { status: "error", reason }
  }

  if (reason && OPERATIONAL_SKIP_FALLBACK_REASONS.has(reason)) {
    return { status: "skipped", reason }
  }

  if (input.result === "fallback") {
    return { status: "skipped", reason: reason ?? "fallback" }
  }

  if (input.hasResponse === false && input.result !== "success") {
    return { status: "skipped", reason: reason ?? "no_response" }
  }

  return { status: "success", reason: null }
}

/**
 * Chuẩn hoá kết quả của một lượt Master Agent (`MasterAgentTurnTrace`).
 * Lượt có `errors[]` nhưng vẫn tạo được phản hồi/text được tính là `recovered`
 * thay vì `error` kỹ thuật chưa hồi phục.
 */
export function classifyMasterAgentTurn(input: {
  errors: readonly {
    provider?: string | null
    model?: string | null
    message?: string | null
  }[]
  messageStatus?: string | null
  hasAssistantOutput: boolean
}): { status: BotLogStatus; reason: string | null } {
  if (input.messageStatus === "failed") {
    return { status: "error", reason: "master_agent_failed" }
  }

  if (input.errors.length === 0) {
    return { status: "success", reason: null }
  }

  if (input.hasAssistantOutput) {
    return { status: "recovered", reason: "master_agent_recovered" }
  }

  return { status: "error", reason: "master_agent_error" }
}

/**
 * Tính phân vị gần đúng (ví dụ `0.95` cho p95) từ mảng độ trễ dương.
 */
export function computePercentile(
  values: readonly number[],
  percentile: number,
): number | null {
  if (values.length === 0) {
    return null
  }
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(percentile * sorted.length) - 1),
  )
  return sorted[index] ?? null
}
