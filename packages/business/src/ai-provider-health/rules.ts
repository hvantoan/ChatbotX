import type { AIAgentModelConfig } from "@inboxos.io/database/partials"

/**
 * Sức khỏe provider là trạng thái suy ra từ kết quả gọi thật (CB-79), không có
 * job dò định kỳ. Module này chỉ chứa luật thuần: không Redis, không DB, để
 * worker và builder dùng chung đúng một định nghĩa.
 */
export type AiProviderHealthKind = "invalidKey" | "temporary"

export type AiProviderHealthState = "healthy" | AiProviderHealthKind

export type AiProviderHealthRecord = {
  kind: AiProviderHealthKind
  /** Lý do ngắn, log-friendly: `invalid_api_key`, `http_429`, `transport_timeout`. */
  reason: string
  /** Thời điểm ghi nhận gần nhất (epoch ms) — cũng là mốc "từ khi nào". */
  since: number
  /** Số lần lỗi liên tiếp trong cửa sổ 15 phút. */
  failures: number
}

/** Ba lỗi liên tiếp trong 15 phút thì tạm loại provider. */
export const AI_PROVIDER_FAILURE_THRESHOLD = 3

export const AI_PROVIDER_FAILURE_WINDOW_MS = 15 * 60 * 1000

/** Loại tạm kéo dài 10 phút, sau đó provider được thử lại tự động. */
export const AI_PROVIDER_TEMPORARY_EXCLUSION_MS = 10 * 60 * 1000

const INVALID_API_KEY_REASON = "invalid_api_key"

/**
 * Các lỗi thuộc nhóm "thử lại có thể qua": timeout, 5xx, 429, lỗi mạng và lỗi
 * chưa phân loại được. Lỗi 4xx khác (model không tồn tại, prompt sai,
 * context_length) không phải lỗi provider nên không bị đếm.
 */
const TRANSIENT_REASON_PATTERN =
  /^(?:http_(?:5\d\d|408|425|429)|transport_timeout|attempt_timeout|unknown_failure|retryable_.+)$/

/** Khóa Redis cho một provider của một workspace. */
export function providerHealthKey(
  workspaceId: string,
  providerKey: string,
): string {
  return `ai-provider-health:${workspaceId}:${providerKey}`
}

/**
 * Khóa provider trong một entry model: provider dựng sẵn dùng tên provider, còn
 * mỗi kết nối OpenAI-compatible là một provider riêng nên phải kèm id.
 */
export function providerHealthKeyFromModel(entry: AIAgentModelConfig): string {
  return "kind" in entry
    ? openaiCompatibleHealthKey(entry.integrationId)
    : entry.provider
}

/** Khóa của một kết nối OpenAI-compatible cụ thể. */
export function openaiCompatibleHealthKey(integrationId: string): string {
  return `openaiCompatible:${integrationId}`
}

/** `null` nghĩa là lỗi này không nói gì về sức khỏe provider. */
export function classifyProviderHealthFailure(
  reason: string,
): AiProviderHealthKind | null {
  if (reason === INVALID_API_KEY_REASON) {
    return "invalidKey"
  }
  if (TRANSIENT_REASON_PATTERN.test(reason)) {
    return "temporary"
  }
  return null
}

/**
 * Provider đang bị loại khỏi chuỗi fallback hay không. Loại vĩnh viễn (sai
 * quyền/khóa) không tự hết theo thời gian; loại tạm hết sau 10 phút kể từ lần
 * lỗi thứ ba.
 */
export function isProviderHealthRecordExcluded(
  record: AiProviderHealthRecord,
  now: number,
): boolean {
  if (record.kind === "invalidKey") {
    return true
  }
  if (record.failures < AI_PROVIDER_FAILURE_THRESHOLD) {
    return false
  }
  return now - record.since < AI_PROVIDER_TEMPORARY_EXCLUSION_MS
}

/**
 * Bản ghi kế tiếp sau một lần gọi thất bại. Lần lỗi nằm ngoài cửa sổ (bản ghi
 * đã hết hạn hoặc vừa được thử lại sau 10 phút) thì đếm lại từ 1.
 */
export function nextProviderHealthRecord(
  current: AiProviderHealthRecord | null,
  reason: string,
  now: number,
): AiProviderHealthRecord | null {
  const kind = classifyProviderHealthFailure(reason)
  if (!kind) {
    return null
  }
  if (kind === "invalidKey") {
    return {
      kind,
      reason,
      since: now,
      failures: AI_PROVIDER_FAILURE_THRESHOLD,
    }
  }

  /**
   * Khóa đã bị từ chối thì một lỗi tạm thời không được hạ cấp xuống loại 10
   * phút: khóa vẫn sai cho tới khi workspace lưu lại kết nối.
   */
  if (current?.kind === "invalidKey") {
    return current
  }

  const windowOpen =
    current?.kind === "temporary" &&
    (current.failures >= AI_PROVIDER_FAILURE_THRESHOLD
      ? now - current.since < AI_PROVIDER_TEMPORARY_EXCLUSION_MS
      : now - current.since < AI_PROVIDER_FAILURE_WINDOW_MS)
  const failures = (windowOpen ? current.failures : 0) + 1

  return { kind, reason, since: now, failures }
}

/**
 * TTL của bản ghi trong Redis: `undefined` = không hết hạn (loại vĩnh viễn).
 * Bản ghi đang đếm lỗi sống 15 phút, bản ghi đã bị loại sống 10 phút để
 * provider tự được thử lại.
 */
export function providerHealthRecordTtlSeconds(
  record: AiProviderHealthRecord,
): number | undefined {
  if (record.kind === "invalidKey") {
    return
  }
  return record.failures >= AI_PROVIDER_FAILURE_THRESHOLD
    ? AI_PROVIDER_TEMPORARY_EXCLUSION_MS / 1000
    : AI_PROVIDER_FAILURE_WINDOW_MS / 1000
}

/**
 * Bỏ các provider đang bị loại khỏi danh sách fallback. Chuỗi không bao giờ
 * rỗng: nếu tất cả đều bị loại thì vẫn trả provider đầu tiên theo thứ tự đã
 * cấu hình, vì thử một provider hỏng vẫn hơn không trả lời khách.
 */
export function pickUsableProviders<T extends AIAgentModelConfig>(
  providers: readonly T[],
  records: Readonly<Record<string, AiProviderHealthRecord | null>>,
  now: number,
): T[] {
  if (providers.length === 0) {
    return []
  }
  const usable = providers.filter((provider) => {
    const record = records[providerHealthKeyFromModel(provider)]
    return !(record && isProviderHealthRecordExcluded(record, now))
  })
  return usable.length > 0 ? usable : [providers[0]]
}

/** Cảnh báo chỉ hiện khi workspace có provider nhưng còn tối đa một cái dùng được. */
export function summarizeProviderHealth(usableFlags: readonly boolean[]): {
  total: number
  usableCount: number
  warning: boolean
} {
  const total = usableFlags.length
  const usableCount = usableFlags.filter(Boolean).length
  return { total, usableCount, warning: total > 0 && usableCount <= 1 }
}
