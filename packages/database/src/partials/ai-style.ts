import { z } from "zod"

/** Trạng thái phiên bản hồ sơ phong cách theo kênh hoặc toàn workspace. */
export const aiStyleProfileStatuses = z.enum(["draft", "active", "archived"])
export type AiStyleProfileStatus = z.infer<typeof aiStyleProfileStatuses>

/** Nguồn gốc của một mẫu hội thoại trong bộ nhớ vector L2. */
export const aiMemorySources = z.enum([
  "history",
  "used_draft",
  "edited_draft",
  "manual",
])
export type AiMemorySource = z.infer<typeof aiMemorySources>

/** Vòng đời của một mẫu bộ nhớ L2. */
export const aiMemoryStatuses = z.enum(["active", "superseded", "archived"])
export type AiMemoryStatus = z.infer<typeof aiMemoryStatuses>

/** Số liệu phong cách L1 trích xuất deterministic từ lịch sử chat. */
export const aiStyleMetricsSchema = z.object({
  avgCharsPerBubble: z.number().min(0),
  avgBubblesPerTurn: z.number().min(0),
  medianPauseMs: z.number().min(0),
  emojiRate: z.number().min(0).max(1),
  topEmojis: z.array(z.string()).max(10),
  usesPeriodAtEnd: z.boolean(),
  pronounPair: z.object({
    self: z.string().max(40),
    customer: z.string().max(40),
  }),
  greetingPatterns: z.array(z.string().max(200)).max(10),
  closingPatterns: z.array(z.string().max(200)).max(10),
})
export type AiStyleMetrics = z.infer<typeof aiStyleMetricsSchema>

/** Quy tắc giọng điệu L2 được LLM chưng cất hoặc quản trị viên chỉnh tay. */
export const aiStyleRulesSchema = z.object({
  toneSummary: z.string().max(1000),
  preferredPhrases: z.array(z.string().max(200)).max(30),
  avoidPhrases: z.array(z.string().max(200)).max(30),
  replyFlowRule: z.string().max(1000),
})
export type AiStyleRules = z.infer<typeof aiStyleRulesSchema>

/** Thống kê lần quét tạo ra phiên bản hồ sơ phong cách. */
export const aiStyleSourceStatsSchema = z.object({
  scannedConversations: z.number().int().min(0),
  scannedTurns: z.number().int().min(0),
  maskedPiiCount: z.number().int().min(0),
  rangeDays: z.number().int().min(1).max(90),
  senderIds: z.array(z.string()),
  lastScanAt: z.string(),
})
export type AiStyleSourceStats = z.infer<typeof aiStyleSourceStatsSchema>

/** Trọng số tin cậy theo nguồn học tăng trưởng (bản sửa của trợ lý luôn cao nhất). */
export const AI_MEMORY_SOURCE_WEIGHTS: Record<AiMemorySource, number> = {
  edited_draft: 1.0,
  manual: 0.95,
  used_draft: 0.85,
  history: 0.6,
}

/** Ngưỡng cosine similarity coi là trùng ý để gộp hoặc ghi đè mẫu cũ. */
export const AI_MEMORY_DEDUP_THRESHOLD = 0.92

/** Số lượng mẫu bộ nhớ active tối đa trên mỗi inbox (hoặc global). */
export const AI_MEMORY_MAX_ACTIVE_PER_SCOPE = 500
