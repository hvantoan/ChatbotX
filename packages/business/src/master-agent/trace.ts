import type {
  MasterAgentTurnTrace,
  MasterAgentTurnTraceError,
  MasterAgentTurnTraceStep,
  MasterAgentTurnTraceToolCall,
} from "@inboxos.io/database/partials"

/**
 * Version of the built-in instruction set (`MASTER_AGENT_DEFAULT_PROMPT` plus
 * the per-turn framing in the worker). Bump it whenever the prompt text
 * changes so a stored trace says which harness version produced it.
 */
export const MASTER_AGENT_PROMPT_VERSION = "2026-12-06"

/** Largest single tool result a trace keeps, in bytes. */
export const MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES = 8 * 1024

/** Largest one trace row may be, in bytes (all steps, messages and metadata). */
export const MASTER_AGENT_TRACE_MAX_ROW_BYTES = 256 * 1024

/**
 * Depth at which a tool result's object graph stops being walked. Real tool
 * payloads are shallow; this only stops a pathological (or cyclic) one from
 * hanging the turn.
 */
const MAX_SCRUB_DEPTH = 12

/**
 * Keys whose value is a credential, never trace content. Deliberately narrow:
 * `tokenId`, `tokens` and `totalTokens` are legitimate trace data.
 */
const SECRET_KEY_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[-_]?key|apikey|secret|client[-_]?secret|password|passwd|private[-_]?key|access[-_]?token|refresh[-_]?token|credential|credentials)$/i

/**
 * Credential shapes redacted anywhere in a string, unchanged by profile: a
 * minted master-agent credential inside a URL, a JWT echoed in an error, a
 * provider key in a tool result. These are unambiguous, so no context needed.
 */
const STRONG_VALUE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // The turn credential: `ma_<header>.<payload>.<signature>`
  [
    /ma_[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gi,
    "[redacted]",
  ],
  // A plain JWT: three base64url segments starting with the `{` header
  [
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gi,
    "[redacted]",
  ],
  // Provider API keys (`sk-…`, `pk-…`, `rk-…`)
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/gi, "[redacted]"],
]

/**
 * Stored turn traces keep the original strict rule for every auth scheme: a
 * trace is nobody's reading material, and `main` shipped exactly this. The
 * narrower rules below exist only for what a model reads.
 */
const TRACE_SCHEME_PATTERN = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi

/** An explicit auth header is a credential whatever follows it. */
const AUTH_HEADER_PATTERN =
  /\b((?:Proxy-)?Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)[^\s"',;]+/gi

/** A bare `Bearer <value>` is always a credential: the scheme has no prose use. */
const STRICT_BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi

/** A bare `Token <value>`: only when it carries a digit or token punctuation. */
const SMART_TOKEN_PATTERN =
  /\bToken\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi

const REDACTED = "[redacted]"

/** A bare `Basic <value>` candidate; the value decides whether it is a secret. */
const BASIC_AUTH_PATTERN = /\bBasic\s+([A-Za-z0-9+/=-]{8,})/gi

/** A Basic value with a digit or base64 symbol is a credential, not a word. */
const BASIC_CREDENTIAL_HINT = /[0-9+/=-]/

const BASE64_SHAPE = /^[A-Za-z0-9+/]+={0,2}$/
const PRINTABLE_WITH_COLON = /^[\x20-\x7e]+:[\x20-\x7e]*$/

/**
 * `Basic dXNlcjpwYXNz` is `user:pass` encoded: a real credential with no digit
 * and no padding. Decode the value and accept it only when it is printable
 * ASCII around a colon, so `Basic TypeScript` (letters that happen to be valid
 * base64) is left alone.
 */
const looksLikeBasicCredentials = (value: string): boolean => {
  if (value.length % 4 !== 0 || !BASE64_SHAPE.test(value)) {
    return false
  }
  try {
    return PRINTABLE_WITH_COLON.test(atob(value))
  } catch {
    return false
  }
}
const DEPTH_MARKER = "…[skipped, depth limit]"
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const truncationMarker = (originalBytes: number): string =>
  `…[truncated, original ${originalBytes} bytes]`

const byteLength = (value: string): number => encoder.encode(value).length

/**
 * Cuts a string to roughly `maxBytes` UTF-8 bytes and appends the standard
 * truncation marker. Returns the input untouched (and reports it) when it
 * already fits.
 */
const truncateToBytes = (
  value: string,
  maxBytes: number,
): { value: string; truncated: boolean } => {
  const originalBytes = byteLength(value)
  if (originalBytes <= maxBytes) {
    return { value, truncated: false }
  }
  const marker = truncationMarker(originalBytes)
  const budget = Math.max(0, maxBytes - byteLength(marker))
  // Decode the cut prefix back to text: a multi-byte character split at the
  // boundary becomes a replacement character, never invalid UTF-8.
  const kept = decoder.decode(encoder.encode(value).subarray(0, budget))
  return { value: `${kept}${marker}`, truncated: true }
}

/**
 * Who will read the scrubbed text.
 *
 * `trace` — the stored turn record: strict for all three auth schemes, the
 * behavior `main` shipped, because nothing human should ever read a trace and
 * find a live credential in it.
 *
 * `payload` — what is handed to a model: a header and a bare `Bearer` are
 * always credentials, while a bare `Basic`/`Token` is decided per value. A
 * document chunk that says "Basic troubleshooting" must survive; a leaked
 * alphabetic bearer token must not.
 */
type ScrubProfile = "trace" | "payload"

const scrubString = (value: string, profile: ScrubProfile): string => {
  let scrubbed = value
  for (const [pattern, replacement] of STRONG_VALUE_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, replacement)
  }
  if (profile === "trace") {
    return scrubbed.replace(TRACE_SCHEME_PATTERN, "$1 [redacted]")
  }
  scrubbed = scrubbed
    .replace(AUTH_HEADER_PATTERN, "$1[redacted]")
    .replace(STRICT_BEARER_PATTERN, "Bearer [redacted]")
    .replace(SMART_TOKEN_PATTERN, "Token [redacted]")
  // Basic is decided per match: digits/base64 symbols mean a credential, and
  // so does a base64 value that decodes to `user:pass`. "Basic troubleshooting"
  // stays as written.
  return scrubbed.replace(BASIC_AUTH_PATTERN, (match, candidate: string) =>
    BASIC_CREDENTIAL_HINT.test(candidate) ||
    looksLikeBasicCredentials(candidate)
      ? `Basic ${REDACTED}`
      : match,
  )
}

/**
 * A JSON value that is safe to store in a trace's `jsonb` column: what
 * `scrubValue` returns, so no credential can leak through a loose `unknown`.
 */
export type MasterAgentTraceJson =
  | string
  | number
  | boolean
  | null
  | MasterAgentTraceJson[]
  | { [key: string]: MasterAgentTraceJson }

/**
 * Deep-copies a JSON-ish value with credential keys redacted and credential
 * shapes scrubbed out of every string. Rebuilding (rather than mutating) the
 * value also breaks object cycles at `MAX_SCRUB_DEPTH`.
 */
const scrubValue = (
  value: unknown,
  profile: ScrubProfile,
  depth = 0,
): MasterAgentTraceJson => {
  if (typeof value === "string") {
    return scrubString(value, profile)
  }
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "undefined"
  ) {
    return value ?? null
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString()
  }
  if (depth >= MAX_SCRUB_DEPTH) {
    return DEPTH_MARKER
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, profile, depth + 1))
  }
  if (typeof value === "object") {
    const scrubbed: Record<string, MasterAgentTraceJson> = {}
    for (const [key, item] of Object.entries(value)) {
      scrubbed[key] = SECRET_KEY_PATTERN.test(key)
        ? REDACTED
        : scrubValue(item, profile, depth + 1)
    }
    return scrubbed
  }
  // Functions, symbols, bigints: not trace data.
  return String(value)
}

/**
 * The trace's own credential scrubber, exposed for callers that hand a tool
 * result to a model: once a payload is serialized, a token is plain text and
 * key-based redaction can no longer see it. Redacting first (and only through
 * this function) keeps one scrubbing rule for storage and for the prompt.
 */
export const scrubMasterAgentPayload = (value: unknown): MasterAgentTraceJson =>
  scrubValue(value, "payload")

const stringify = (value: MasterAgentTraceJson): string => {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

const jsonBytes = (value: unknown): number => {
  try {
    return byteLength(JSON.stringify(value) ?? "")
  } catch {
    // A value JSON cannot serialize counts as over budget, so the cap keeps
    // dropping parts instead of throwing out of the write path.
    return Number.POSITIVE_INFINITY
  }
}

/**
 * A tool call argument or result plus whether the per-value cap cut it. A cut
 * value is stored as the truncated JSON text (or string) with the marker, so a
 * huge object no longer parses as an object — the marker is the signal.
 */
const capTraceValue = (
  result: MasterAgentTraceJson,
): { value: MasterAgentTraceJson; truncated: boolean } => {
  if (typeof result === "string") {
    const capped = truncateToBytes(
      result,
      MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
    )
    return { value: capped.value, truncated: capped.truncated }
  }
  const serialized = stringify(result)
  const capped = truncateToBytes(
    serialized,
    MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
  )
  return capped.truncated
    ? { value: capped.value, truncated: true }
    : { value: result, truncated: false }
}

/** One step of a turn as the worker observed it, before scrub and capping. */
export type MasterAgentTurnTraceStepInput = {
  stepNumber?: number
  text?: string
  finishReason?: string
  toolCalls: ReadonlyArray<{
    toolCallId: string
    toolName: string
    args?: unknown
    result?: unknown
    error?: string
  }>
}

/**
 * Everything the worker knows about a turn when it finishes it. The builder
 * below scrubs credentials and applies both size caps, so a caller can pass
 * the raw tool payloads.
 */
export type MasterAgentTurnTraceInput = {
  route?: { name: string; decidedBy: string } | null
  model?: string | null
  provider?: string | null
  messages: ReadonlyArray<{ role: string; content: string }>
  steps: readonly MasterAgentTurnTraceStepInput[]
  usage?: unknown
  costUsd?: number | null
  durationMs?: number | null
  errors?: ReadonlyArray<{
    provider?: string
    model?: string
    message: string
  }>
}

type TraceCut = {
  toolResults: number
  arguments: number
  steps: number
  messages: number
  originalBytes?: number
}

/**
 * Fits a trace into the row budget: steps are dropped from the end (the
 * newest step last), then the oldest messages, and finally a single oversized
 * message is shortened. Every cut is reported in `truncated`, and anything cut
 * inline carries the standard `…[truncated, original N bytes]` marker.
 */
const capToRowBudget = (
  base: MasterAgentTurnTrace,
  cutToolResults: { arguments: number; toolResults: number },
): MasterAgentTurnTrace => {
  const cut: TraceCut = {
    arguments: cutToolResults.arguments,
    toolResults: cutToolResults.toolResults,
    steps: 0,
    messages: 0,
  }
  const draft: MasterAgentTurnTrace = {
    ...base,
    messages: [...base.messages],
    steps: [...base.steps],
  }
  const applyCut = (): void => {
    if (
      cut.arguments ||
      cut.toolResults ||
      cut.steps ||
      cut.messages ||
      cut.originalBytes
    ) {
      draft.truncated = { ...cut }
    } else {
      draft.truncated = undefined
    }
  }
  const fits = (): boolean => {
    applyCut()
    return jsonBytes(draft) <= MASTER_AGENT_TRACE_MAX_ROW_BYTES
  }

  if (fits()) {
    return draft
  }
  // The marker the row carries must say how big the payload was before the
  // budget cut it, so a reader can tell a short turn from a truncated one.
  cut.originalBytes = jsonBytes(draft)
  while (draft.steps.length > 0 && !fits()) {
    draft.steps.pop()
    cut.steps += 1
  }
  while (draft.messages.length > 0 && !fits()) {
    if (draft.messages.length === 1) {
      // The remaining message is itself too big: keep its start rather than
      // dropping the only input the model saw.
      const [only] = draft.messages
      if (only) {
        draft.messages[0] = {
          role: only.role,
          content: truncateToBytes(
            only.content,
            Math.floor(MASTER_AGENT_TRACE_MAX_ROW_BYTES / 2),
          ).value,
        }
        if (fits()) {
          break
        }
      }
    }
    draft.messages.shift()
    cut.messages += 1
  }
  if (!fits()) {
    // Only the metadata is left; a huge provider usage blob must go too.
    draft.usage = null
  }
  while (!fits() && draft.errors.length > 0) {
    draft.errors.pop()
  }
  applyCut()
  return draft
}

/**
 * Assembles the trace row content for one finished turn: scrubs credentials
 * first (nothing secret is ever written), caps every tool result, then fits
 * the whole payload into the row budget. Pure, so the write path is testable
 * without a database.
 */
export const buildMasterAgentTurnTrace = (
  input: MasterAgentTurnTraceInput,
): MasterAgentTurnTrace => {
  let truncatedToolResults = 0
  let truncatedArguments = 0

  const steps: MasterAgentTurnTraceStep[] = input.steps.map((step, index) => ({
    stepNumber: step.stepNumber ?? index,
    text: scrubString(step.text ?? "", "trace"),
    finishReason: scrubString(step.finishReason ?? "", "trace"),
    toolCalls: step.toolCalls.map((call): MasterAgentTurnTraceToolCall => {
      const cappedArgs = capTraceValue(scrubValue(call.args ?? {}, "trace"))
      if (cappedArgs.truncated) {
        truncatedArguments += 1
      }
      // `undefined` means the call produced nothing (an interrupted step),
      // which must not be stored as a `null` result.
      const capped =
        call.result === undefined
          ? { value: undefined, truncated: false }
          : capTraceValue(scrubValue(call.result, "trace"))
      if (capped.truncated) {
        truncatedToolResults += 1
      }
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        args: cappedArgs.value ?? {},
        ...(capped.value === undefined ? {} : { result: capped.value }),
        ...(call.error ? { error: scrubString(call.error, "trace") } : {}),
      }
    }),
  }))

  const errors: MasterAgentTurnTraceError[] = (input.errors ?? []).map(
    (error) => ({
      ...(error.provider
        ? { provider: scrubString(error.provider, "trace") }
        : {}),
      ...(error.model ? { model: scrubString(error.model, "trace") } : {}),
      message: scrubString(error.message, "trace"),
    }),
  )

  const payload: MasterAgentTurnTrace = {
    systemPromptVersion: MASTER_AGENT_PROMPT_VERSION,
    route: input.route
      ? {
          name: scrubString(input.route.name, "trace"),
          decidedBy: scrubString(input.route.decidedBy, "trace"),
        }
      : null,
    model: input.model ?? null,
    provider: input.provider ?? null,
    messages: input.messages.map((message) => ({
      role: message.role,
      content: scrubString(message.content, "trace"),
    })),
    steps,
    usage: input.usage === undefined ? null : scrubValue(input.usage, "trace"),
    // Providers do not report a price; a later pricing table fills this in.
    costUsd: input.costUsd ?? null,
    stepCount: steps.length,
    durationMs: input.durationMs ?? null,
    errors,
  }

  return capToRowBudget(payload, {
    arguments: truncatedArguments,
    toolResults: truncatedToolResults,
  })
}
