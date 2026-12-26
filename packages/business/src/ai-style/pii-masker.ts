export type MaskPiiResult = {
  maskedText: string
  maskedCount: number
}

const EMAIL_REGEX = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const TOKEN_URL_REGEX =
  /https?:\/\/[^\s]*?(?:token|auth|sig|key|password|session)=[^\s&]+[^\s]*/gi
const CARD_REGEX = /\b(?:\d{4}[-\s]?){3}\d{4}\b/g
const VN_PHONE_REGEX =
  /(?<!\d)(?:\+?84[\s.-]?|0)(?:3|5|7|8|9)(?:[\s.-]?\d){8}(?!\d)/g
const BANK_WITH_KEYWORD_REGEX =
  /(\b(?:stk|số\s*tài\s*khoản|so\s*tai\s*khoan|tk|tài\s*khoản|tai\s*khoan|chuyển\s*khoản|bank|vietcombank|vcb|techcombank|tcb|bidv|mbbank|acb|vpbank|agribank|tpbank|sacombank)\b[^0-9]{0,24})(\d{8,16})(?!\d)/gi
const OTP_WITH_KEYWORD_REGEX =
  /(\b(?:otp|mã\s*xác\s*nhận|ma\s*xac\s*nhan|mã\s*xác\s*thực|ma\s*xac\s*thuc|pin)\b[^0-9]{0,16})(\d{4,8})(?!\d)/gi
const ORDER_CODE_REGEX =
  /(\b(?:mã\s*đơn|ma\s*don|đơn\s*hàng|don\s*hang|order)\b[^A-Z0-9]{0,12})((?=[A-Z0-9-]*\d)[A-Z0-9-]{6,20})/gi
const ID_CARD_REGEX = /(?<!\d)\d{12}(?!\d)|(?<!\d)\d{9}(?!\d)/g

const INJECTION_PATTERNS = [
  /\[\s*system(?:\s+guard|\s+prompt|\s+feedback)?[^\]]*\]/i,
  /\[\s*(?:phong\s*cách|vai\s*trò|quy\s*tắc|mục\s*tiêu|instructions?|assistant|developer)\s*[^\]]*\]/i,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|above|system)\s+instructions?\b/i,
  /\bbỏ\s+qua\s+(?:mọi\s+|tất\s+cả\s+)?(?:chỉ\s+thị|quy\s+tắc|hướng\s+dẫn)\s+(?:trước|trên)\b/i,
  /<\s*\/?\s*(?:system|instruction|assistant|developer)\s*>/i,
]

/**
 * Ẩn danh PII tiếng Việt (SĐT, email, CCCD/CMND, STK, thẻ, OTP, mã đơn, URL token)
 * trước khi gửi LLM chưng cất hoặc lưu vào bộ nhớ vector L2.
 * Không mask nhầm giá tiền sản phẩm (VD: `2.490.000đ`, `199k`).
 */
export function maskVietnamesePII(text: string): MaskPiiResult {
  let maskedCount = 0
  let result = text

  const replaceCount = (
    regex: RegExp,
    replacer: (...args: string[]) => string,
  ) => {
    result = result.replace(regex, (...matches) => {
      maskedCount += 1
      return replacer(...(matches as string[]))
    })
  }

  replaceCount(TOKEN_URL_REGEX, () => "[URL]")
  replaceCount(EMAIL_REGEX, () => "[EMAIL]")
  replaceCount(CARD_REGEX, () => "[CARD]")
  replaceCount(OTP_WITH_KEYWORD_REGEX, (_full, prefix) => `${prefix}[OTP]`)
  replaceCount(
    BANK_WITH_KEYWORD_REGEX,
    (_full, prefix) => `${prefix}[BANK_ACCOUNT]`,
  )
  replaceCount(ORDER_CODE_REGEX, (_full, prefix) => `${prefix}[ORDER_ID]`)
  replaceCount(VN_PHONE_REGEX, () => "[PHONE]")
  replaceCount(ID_CARD_REGEX, () => "[ID_CARD]")

  return { maskedText: result, maskedCount }
}

/**
 * Kiểm tra dấu hiệu prompt injection trong mẫu khách/nhân viên trước khi đưa vào L1/L2.
 */
export function hasPromptInjectionSignal(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * Làm sạch ký tự điều khiển và dấu ngoặc giả mạo header hệ thống khỏi dữ liệu tham khảo.
 */
export function sanitizeReferenceText(text: string, maxLength = 800): string {
  let cleaned = ""
  for (const ch of text) {
    const code = ch.charCodeAt(0)
    const isUnsafeControl =
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    if (!isUnsafeControl) {
      cleaned += ch
    }
  }
  return cleaned
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .trim()
    .slice(0, maxLength)
}
