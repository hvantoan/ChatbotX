import { scrubMasterAgentPayload } from "@inboxos.io/business/master-agent/trace"
import { logger } from "../logger"

export type OutputGuardFlag =
  | "secret_redacted"
  | "internal_block_removed"
  | "fence_marker_removed"
  | "invariant_rules_removed"
  | "empty_fallback"

export type GuardMasterAgentOutputOptions = {
  language?: string | null
  workspaceId?: string
  sessionId?: string
  messageId?: string
}

export type GuardMasterAgentOutputResult = {
  text: string
  redacted: boolean
  flags: OutputGuardFlag[]
}

const INTERNAL_BLOCK_PATTERNS: readonly RegExp[] = [
  /<<<UNTRUSTED_TOOL_RESULT(?:\s+[^>\r\n]*)?>>>[\s\S]*?<<<END_UNTRUSTED_TOOL_RESULT>>>/g,
  /<<<WORKSPACE_INSTRUCTIONS>>>[\s\S]*?<<<END_WORKSPACE_INSTRUCTIONS>>>/g,
  /<<<OPERATIONAL_GUIDE>>>[\s\S]*?<<<END_OPERATIONAL_GUIDE>>>/g,
  /<<<PAGE_CONTEXT>>>[\s\S]*?<<<END_PAGE_CONTEXT>>>/g,
]

const UNCLOSED_INTERNAL_BLOCK_PATTERN =
  /<<<(?:UNTRUSTED_TOOL_RESULT|WORKSPACE_INSTRUCTIONS|OPERATIONAL_GUIDE|PAGE_CONTEXT)(?:\s+[^\r\n>]*)?(?:>>>)?[\s\S]*$/g

const INVARIANT_RULES_PATTERN =
  /\bINVARIANT RULES\b[^\r\n]*(?:\r?\n[ \t]*\d+\.[^\r\n]*)*/g

const FENCE_MARKER_PATTERN = /<<<[^\r\n>]*>>>/g

const UNCLOSED_INTERNAL_MARKER_PATTERN =
  /<<<(?:END_)?(?:UNTRUSTED_TOOL_RESULT|WORKSPACE_INSTRUCTIONS|OPERATIONAL_GUIDE|PAGE_CONTEXT)(?:\s+[^\r\n>]*)?/g

const FALLBACK_VI =
  "Tôi không thể hiển thị nội dung này vì chứa thông tin nhạy cảm hoặc cấu trúc nội bộ. Bạn vui lòng yêu cầu lại cụ thể hơn nếu cần hỗ trợ."

const FALLBACK_EN =
  "I cannot display this response because it contained sensitive information or internal harness content. Please rephrase your request if you still need help."

export const safeMasterAgentOutputFallback = (
  language?: string | null,
): string =>
  language?.trim().toLowerCase().startsWith("vi") ? FALLBACK_VI : FALLBACK_EN

/**
 * Kiểm tra và làm sạch câu trả lời cuối của Master Agent trước khi lưu vào
 * `completeTurn`: tái sử dụng bộ che bí mật trong `trace.ts`, xóa trọn các khối
 * và thẻ phân cách nội bộ (`<<<...>>>`, `INVARIANT RULES`), ghi log cảnh báo
 * không chứa secret khi phải can thiệp và dùng fallback theo ngôn ngữ nếu rỗng.
 */
export const guardMasterAgentOutput = (
  text: string,
  options: GuardMasterAgentOutputOptions = {},
): GuardMasterAgentOutputResult => {
  const flags: OutputGuardFlag[] = []
  const scrubbedValue = scrubMasterAgentPayload(text)
  let sanitized = typeof scrubbedValue === "string" ? scrubbedValue : text
  if (sanitized !== text) {
    flags.push("secret_redacted")
  }

  let removedBlock = false
  for (const pattern of INTERNAL_BLOCK_PATTERNS) {
    const next = sanitized.replace(pattern, "")
    if (next !== sanitized) {
      removedBlock = true
      sanitized = next
    }
  }
  const withoutUnclosedBlock = sanitized.replace(
    UNCLOSED_INTERNAL_BLOCK_PATTERN,
    "",
  )
  if (withoutUnclosedBlock !== sanitized) {
    removedBlock = true
    sanitized = withoutUnclosedBlock
  }
  if (removedBlock) {
    flags.push("internal_block_removed")
  }

  const withoutInvariants = sanitized.replace(INVARIANT_RULES_PATTERN, "")
  if (withoutInvariants !== sanitized) {
    flags.push("invariant_rules_removed")
    sanitized = withoutInvariants
  }

  const withoutFences = sanitized
    .replace(FENCE_MARKER_PATTERN, "")
    .replace(UNCLOSED_INTERNAL_MARKER_PATTERN, "")
  if (withoutFences !== sanitized) {
    flags.push("fence_marker_removed")
    sanitized = withoutFences
  }

  sanitized = sanitized.replace(/\n{3,}/g, "\n\n").trim()

  if (!sanitized) {
    flags.push("empty_fallback")
    sanitized = safeMasterAgentOutputFallback(options.language)
  }

  const redacted = flags.length > 0
  if (redacted) {
    logger.warn(
      {
        workspaceId: options.workspaceId,
        sessionId: options.sessionId,
        messageId: options.messageId,
        flags,
      },
      "[master-agent] output guard redacted final reply",
    )
  }

  return { text: sanitized, redacted, flags }
}
