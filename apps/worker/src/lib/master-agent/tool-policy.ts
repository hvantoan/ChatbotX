export type ToolErrorKind = "invalid_params" | "permission_denied" | "other"

export type ToolPolicyOutcome =
  | { kind: "ok"; body: unknown }
  | { kind: "pending"; actionId: string; operationId: string }
  | {
      kind: "error"
      message: string
      errorKind?: ToolErrorKind
      status?: number
    }

export type ToolPolicyBlockReason =
  | "duplicate_error"
  | "invalid_params_limit"
  | "permission_denied"
  | "pagination_limit"

export type ToolPolicyDecision =
  | { allowed: true }
  | { allowed: false; reason: ToolPolicyBlockReason; message: string }

export type TurnToolPolicyOptions = {
  /** Số lần gọi lại tối đa sau lỗi `invalid_params` trên cùng một tool trong một lượt. */
  maxInvalidParamsRetries?: number
  /** Số trang phân trang tối đa liên tiếp trên cùng một list tool trong một lượt. */
  maxPaginationPages?: number
}

export type TurnToolPolicy = {
  checkCall: (
    toolName: string,
    args: Record<string, unknown>,
  ) => ToolPolicyDecision
  recordOutcome: (
    toolName: string,
    args: Record<string, unknown>,
    outcome: ToolPolicyOutcome,
  ) => void
  releaseCall: (toolName: string, args: Record<string, unknown>) => void
}

const DEFAULT_MAX_INVALID_PARAMS_RETRIES = 1
const DEFAULT_MAX_PAGINATION_PAGES = 3
const CONFIRM_ARG = "_confirm"
const INITIAL_PAGE_KEY = "__initial__"

const PAGINATION_REQUEST_KEYS = [
  "cursor",
  "page",
  "offset",
  "after",
  "pageToken",
  "page_token",
  "startAfter",
] as const

const NEXT_CURSOR_RESPONSE_KEYS = [
  "nextCursor",
  "next_cursor",
  "nextPageToken",
] as const

const normalizeArgsObject = (
  args: Record<string, unknown> | null | undefined,
): Record<string, unknown> => {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {}
  }
  const normalized = { ...args }
  delete normalized[CONFIRM_ARG]
  return normalized
}

const canonicalizeValue = (value: unknown, seen: WeakSet<object>): unknown => {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (typeof value !== "object" || value === undefined) {
    return typeof value === "bigint" ? value.toString() : undefined
  }
  if (seen.has(value)) {
    return "[Circular]"
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const normalized = canonicalizeValue(item, seen)
        return normalized === undefined ? null : normalized
      })
    }
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const normalized = canonicalizeValue(
        (value as Record<string, unknown>)[key],
        seen,
      )
      if (normalized !== undefined) {
        Object.defineProperty(sorted, key, {
          value: normalized,
          enumerable: true,
          configurable: true,
          writable: true,
        })
      }
    }
    return sorted
  } finally {
    seen.delete(value)
  }
}

/**
 * Tạo khóa tất định cho `(toolName, args)` không phụ thuộc thứ tự key JSON.
 * Tham số `_confirm` bị loại trước khi băm để model không lách chặn lặp bằng
 * cách thêm cờ xác nhận giả.
 */
export const buildToolCallFingerprint = (
  toolName: string,
  args: Record<string, unknown>,
): string => {
  const normalized = normalizeArgsObject(args)
  const canonical = canonicalizeValue(normalized, new WeakSet<object>())
  return `${toolName}:${JSON.stringify(canonical)}`
}

const hasMeaningfulPaginationValue = (value: unknown): boolean => {
  if (typeof value === "string") {
    return value.trim().length > 0
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.keys(value).length > 0
  }
  return false
}

const hasPaginationParam = (args: Record<string, unknown>): boolean =>
  PAGINATION_REQUEST_KEYS.some((key) => hasMeaningfulPaginationValue(args[key]))

const responseHasNextCursor = (body: unknown): boolean => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return false
  }
  const record = body as Record<string, unknown>
  return NEXT_CURSOR_RESPONSE_KEYS.some((key) =>
    hasMeaningfulPaginationValue(record[key]),
  )
}

const buildPageKey = (args: Record<string, unknown>): string => {
  if (!hasPaginationParam(args)) {
    return INITIAL_PAGE_KEY
  }
  const withoutLimit: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    if (key === "limit") {
      continue
    }
    Object.defineProperty(withoutLimit, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return JSON.stringify(canonicalizeValue(withoutLimit, new WeakSet<object>()))
}

const classifyOutcomeError = (
  outcome: Extract<ToolPolicyOutcome, { kind: "error" }>,
): ToolErrorKind => {
  if (outcome.errorKind) {
    return outcome.errorKind
  }
  if (outcome.status === 401 || outcome.status === 403) {
    return "permission_denied"
  }
  if (outcome.status === 400 || outcome.status === 422) {
    return "invalid_params"
  }
  return "other"
}

/**
 * Giữ trạng thái chính sách gọi tool theo từng lượt Master Agent (không chia sẻ
 * giữa các job) nhằm chặn vòng lặp lỗi trùng, retry sai tham số quá giới hạn,
 * cố gọi lại tool bị từ chối quyền và phân trang quá số trang mặc định.
 */
export const createTurnToolPolicy = (
  options: TurnToolPolicyOptions = {},
): TurnToolPolicy => {
  const maxInvalidParamsRetries =
    options.maxInvalidParamsRetries ?? DEFAULT_MAX_INVALID_PARAMS_RETRIES
  const maxPaginationPages =
    options.maxPaginationPages ?? DEFAULT_MAX_PAGINATION_PAGES

  const failedFingerprints = new Set<string>()
  const permissionDeniedTools = new Set<string>()
  const invalidParamsCounts = new Map<string, number>()
  const seenPages = new Map<string, Set<string>>()
  const inFlightPages = new Map<string, Map<string, number>>()

  const getSeenPages = (toolName: string): Set<string> => {
    let set = seenPages.get(toolName)
    if (!set) {
      set = new Set<string>()
      seenPages.set(toolName, set)
    }
    return set
  }

  const getInFlightPages = (toolName: string): Map<string, number> => {
    let map = inFlightPages.get(toolName)
    if (!map) {
      map = new Map<string, number>()
      inFlightPages.set(toolName, map)
    }
    return map
  }

  const countReservedPages = (toolName: string): number => {
    const seen = seenPages.get(toolName)
    const inFlight = inFlightPages.get(toolName)
    let total = seen?.size ?? 0
    if (inFlight) {
      for (const pageKey of inFlight.keys()) {
        if (!seen?.has(pageKey)) {
          total += 1
        }
      }
    }
    return total
  }

  const releaseInFlightPage = (toolName: string, pageKey: string): void => {
    const inFlight = inFlightPages.get(toolName)
    if (!inFlight) {
      return
    }
    const current = inFlight.get(pageKey)
    if (!current) {
      return
    }
    if (current <= 1) {
      inFlight.delete(pageKey)
    } else {
      inFlight.set(pageKey, current - 1)
    }
  }

  const checkCall = (
    toolName: string,
    args: Record<string, unknown>,
  ): ToolPolicyDecision => {
    if (permissionDeniedTools.has(toolName)) {
      return {
        allowed: false,
        reason: "permission_denied",
        message: `Blocked call to ${toolName}: this operation already returned a permission error (401/403) in this turn. Stop retrying it and do not try to work around the denied permission with another tool; inform the user.`,
      }
    }

    const fingerprint = buildToolCallFingerprint(toolName, args)
    if (failedFingerprints.has(fingerprint)) {
      return {
        allowed: false,
        reason: "duplicate_error",
        message: `Blocked duplicate call to ${toolName}: these exact arguments already failed in this turn. Change the arguments based on the previous error or stop and ask the user.`,
      }
    }

    const invalidParamsFailures = invalidParamsCounts.get(toolName) ?? 0
    if (invalidParamsFailures > maxInvalidParamsRetries) {
      return {
        allowed: false,
        reason: "invalid_params_limit",
        message: `Blocked call to ${toolName}: invalid_params retry limit (${maxInvalidParamsRetries}) reached in this turn. Re-check the tool inputSchema with inspect_tool or ask the user to clarify the required inputs.`,
      }
    }

    const normalizedArgs = normalizeArgsObject(args)
    if (hasPaginationParam(normalizedArgs)) {
      const pageKey = buildPageKey(normalizedArgs)
      const seen = seenPages.get(toolName)
      const inFlight = getInFlightPages(toolName)
      const alreadyCounted = seen?.has(pageKey) || inFlight.has(pageKey)
      if (
        !alreadyCounted &&
        countReservedPages(toolName) >= maxPaginationPages
      ) {
        return {
          allowed: false,
          reason: "pagination_limit",
          message: `Blocked pagination on ${toolName}: reached the default limit of ${maxPaginationPages} pages in this turn. Narrow your filters or ask the user before scanning further.`,
        }
      }
      /**
       * Giữ chỗ trang ngay khi qua `checkCall` để nhiều lời gọi `call_tool`
       * song song trong cùng một step không vượt hạn mức phân trang.
       */
      inFlight.set(pageKey, (inFlight.get(pageKey) ?? 0) + 1)
    }

    return { allowed: true }
  }

  const releaseCall = (
    toolName: string,
    args: Record<string, unknown>,
  ): void => {
    const normalizedArgs = normalizeArgsObject(args)
    if (!hasPaginationParam(normalizedArgs)) {
      return
    }
    releaseInFlightPage(toolName, buildPageKey(normalizedArgs))
  }

  const recordOutcome = (
    toolName: string,
    args: Record<string, unknown>,
    outcome: ToolPolicyOutcome,
  ): void => {
    const normalizedArgs = normalizeArgsObject(args)
    const paginated = hasPaginationParam(normalizedArgs)
    const pageKey = buildPageKey(normalizedArgs)
    if (paginated) {
      releaseInFlightPage(toolName, pageKey)
    }

    if (outcome.kind === "error") {
      const fingerprint = buildToolCallFingerprint(toolName, args)
      failedFingerprints.add(fingerprint)

      const errorKind = classifyOutcomeError(outcome)
      if (errorKind === "permission_denied") {
        permissionDeniedTools.add(toolName)
      } else if (errorKind === "invalid_params") {
        const nextCount = (invalidParamsCounts.get(toolName) ?? 0) + 1
        invalidParamsCounts.set(toolName, nextCount)
      }
      return
    }

    if (outcome.kind !== "ok") {
      return
    }

    /**
     * Lưu khóa trang theo `pageKey` (bỏ qua `limit`) để lượt đọc lại cùng một
     * trang với `limit` nhỏ hơn (phục hồi khi bị cắt 8 KB) không tốn thêm hạn mức.
     */
    if (paginated || responseHasNextCursor(outcome.body)) {
      getSeenPages(toolName).add(pageKey)
    }
  }

  return { checkCall, recordOutcome, releaseCall }
}
