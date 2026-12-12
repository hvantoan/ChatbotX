import type {
  AiProviderHealthEntry,
  AiProviderHealthState,
} from "@inboxos.io/business"

export type ProviderRowHealth = Record<string, AiProviderHealthState>

/**
 * Trạng thái hiển thị trên từng dòng accordion Settings → AI Providers
 * (CB-79). Dòng `openai-compatible` gộp mọi kết nối của nó: chỉ báo hỏng khi
 * không còn kết nối nào dùng được.
 */
export function buildProviderRowHealth(
  entries: readonly AiProviderHealthEntry[],
): ProviderRowHealth {
  const buckets = new Map<string, AiProviderHealthEntry[]>()
  for (const entry of entries) {
    const slug =
      entry.provider === "openaiCompatible"
        ? "openai-compatible"
        : entry.provider
    const bucket = buckets.get(slug)
    if (bucket) {
      bucket.push(entry)
    } else {
      buckets.set(slug, [entry])
    }
  }

  const rows: ProviderRowHealth = {}
  for (const [slug, bucket] of buckets) {
    if (bucket.some((entry) => entry.usable)) {
      rows[slug] = "healthy"
      continue
    }
    rows[slug] = bucket.some((entry) => entry.state === "invalidKey")
      ? "invalidKey"
      : "temporary"
  }
  return rows
}
