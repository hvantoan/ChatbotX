import z from "zod"

/**
 * Who wrote one turn of a Master Agent session. `user` is the workspace member
 * (or workspace-token caller); `assistant` is the agent.
 */
export const masterAgentMessageRoles = z.enum(["user", "assistant"])
export type MasterAgentMessageRole = z.infer<typeof masterAgentMessageRoles>

/**
 * Lifecycle of an assistant turn: `pending` while the queued job runs,
 * `completed` once the reply is stored, `failed` when the job could not
 * produce one. User rows are always `completed`.
 */
export const masterAgentMessageStatuses = z.enum([
  "pending",
  "completed",
  "failed",
])
export type MasterAgentMessageStatus = z.infer<
  typeof masterAgentMessageStatuses
>

/**
 * Lifecycle of a Master Agent action waiting on human approval. `pending` is
 * the only state a confirmation can claim — the claim is an UPDATE guarded by
 * `status = 'pending'`, so two confirmers cannot run the action twice.
 * `expired` rows were never executed; `failed` rows were confirmed but the
 * API call itself did not succeed.
 */
export const masterAgentPendingActionStatuses = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "failed",
])
export type MasterAgentPendingActionStatus = z.infer<
  typeof masterAgentPendingActionStatuses
>

/**
 * The confirmation policy of the operation that produced the action, copied
 * from the catalog's `x-mcp.hitlPolicy` when the row is written so a later
 * spec change never retroactively relaxes a stored pending action.
 */
export const masterAgentHitlPolicies = z.enum([
  "confirm_diff",
  "confirm_outbound",
  "confirm_destructive",
])
export type MasterAgentHitlPolicy = z.infer<typeof masterAgentHitlPolicies>

/**
 * The frozen HTTP shape of the catalog operation a pending action replays on
 * confirm, matching `OperationExecutionShape` in
 * `@inboxos.io/openapi-catalog` plus the display `toolName`. Stored verbatim
 * in the row so a later spec change never makes an approved action execute a
 * different call than the reviewer saw.
 */
export type MasterAgentPendingActionExecutionShape = {
  method: string
  baseUrl: string
  pathTemplate: string
  pathParamNames: string[]
  queryParamNames: string[]
  bodyParamNames: string[]
  toolName: string
}

/**
 * The page the operator is looking at when they send a turn — a bounded hint,
 * never resource data. The agent reads details itself through the catalog with
 * the caller's own permissions, so a forged context can only mislead the
 * model's framing, never widen access.
 */
export const masterAgentPageContextSchema = z.object({
  /** Route segment inside the workspace, e.g. `inbox`, `flows`, `contacts`. */
  page: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** Resource kind when the page is a detail view, e.g. `flow`, `contact`. */
  resource: z
    .string()
    .trim()
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  /** The open resource's id, when the page names one. */
  id: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
})
export type MasterAgentPageContext = z.infer<
  typeof masterAgentPageContextSchema
>

/**
 * One tool call of a traced turn: what the model asked for and what it got
 * back. `args`/`result` are whatever the tool saw and returned (scrubbed of
 * credentials and size-capped before the row is written); `error` is the
 * message of a failed execution, so a failed turn still shows which call died
 * and why.
 */
export const masterAgentTurnTraceToolCallSchema = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  args: z.unknown(),
  result: z.unknown().optional(),
  error: z.string().optional(),
})
export type MasterAgentTurnTraceToolCall = z.infer<
  typeof masterAgentTurnTraceToolCallSchema
>

/** One model step: its text, why it stopped and the tool calls it made. */
export const masterAgentTurnTraceStepSchema = z.object({
  stepNumber: z.number().int().nonnegative(),
  text: z.string(),
  finishReason: z.string(),
  toolCalls: z.array(masterAgentTurnTraceToolCallSchema),
})
export type MasterAgentTurnTraceStep = z.infer<
  typeof masterAgentTurnTraceStepSchema
>

/** A provider/model failure the turn swallowed while falling back. */
export const masterAgentTurnTraceErrorSchema = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
  message: z.string(),
})
export type MasterAgentTurnTraceError = z.infer<
  typeof masterAgentTurnTraceErrorSchema
>

/**
 * The complete, replayable history of one Master Agent turn — the product
 * decision of 2026-11-27: every turn, failed ones included, keeps what the
 * model saw and did so the harness (prompt, tools, guards) can be analysed.
 *
 * Built by the worker's turn handler and written by
 * `masterAgentService.completeTurn` after credentials are scrubbed and the
 * payload is capped, so a stored row never exceeds the row budget and never
 * holds a token. Tool results are capped individually first; the whole payload
 * is then capped step by step (then oldest message first), and `truncated`
 * records what was cut.
 */
export const masterAgentTurnTraceSchema = z.object({
  /** Version of the built-in instruction set that ran the turn. */
  systemPromptVersion: z.string(),
  /** Router decision, when the turn got that far. */
  route: z.object({ name: z.string(), decidedBy: z.string() }).nullable(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  /** The conversation the model was given, oldest first. */
  messages: z.array(z.object({ role: z.string(), content: z.string() })),
  steps: z.array(masterAgentTurnTraceStepSchema),
  /** Token usage of the reply call, when a model produced one. */
  usage: z.unknown().nullable(),
  /** Provider-reported cost in USD; null when the provider reports none. */
  costUsd: z.number().nullable(),
  stepCount: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** Failures the turn hit, including ones it recovered from by falling back. */
  errors: z.array(masterAgentTurnTraceErrorSchema),
  /** What the size cap cut, absent when the payload fit untouched. */
  truncated: z
    .object({
      /** Tool results cut by the per-value cap. */
      toolResults: z.number().int().nonnegative(),
      /** Tool-call arguments cut by the per-value cap. */
      arguments: z.number().int().nonnegative(),
      /** Steps dropped from the end to fit the row budget. */
      steps: z.number().int().nonnegative(),
      /** Messages dropped from the oldest end to fit the row budget. */
      messages: z.number().int().nonnegative(),
      /** Payload size before the row budget cut it, in bytes (row budget only). */
      originalBytes: z.number().int().nonnegative().optional(),
    })
    .optional(),
})
export type MasterAgentTurnTrace = z.infer<typeof masterAgentTurnTraceSchema>
