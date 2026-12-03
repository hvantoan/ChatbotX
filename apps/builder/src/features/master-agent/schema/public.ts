import {
  aiAgentProviderModels,
  masterAgentHitlPolicies,
  masterAgentMessageRoles,
  masterAgentMessageStatuses,
  masterAgentPageContextSchema,
  masterAgentPendingActionStatuses,
  masterAgentTurnTraceSchema,
} from "@inboxos.io/database/partials"
import z from "zod"

/**
 * The page the operator is looking at, as a hint for the turn's router. The
 * bounds come from the shared partial so the API and the worker agree; the
 * descriptions here are what an agent reads in the spec.
 */
export const masterAgentContextResource = masterAgentPageContextSchema.extend({
  page: masterAgentPageContextSchema.shape.page.describe(
    "Route segment inside the workspace the operator is on, e.g. `inbox`, `flows`, `contacts`.",
  ),
  resource: masterAgentPageContextSchema.shape.resource.describe(
    "Resource kind when a detail page is open, e.g. `flow`, `contact`.",
  ),
  id: masterAgentPageContextSchema.shape.id.describe(
    "Id of the open resource, when the page names one. The agent reads the resource itself through the API with the caller's permissions; never send resource data instead.",
  ),
})

export const sendMasterAgentMessageRequest = z.object({
  message: z
    .string()
    .trim()
    .min(1)
    .max(8000)
    .describe(
      "What the assistant should do, in natural language — e.g. a pasted Zoom summary plus the group name and the reminder time.",
    ),
  sessionId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Chat session to continue. Omit to start a new one; the response returns its `sessionId`.",
    ),
  context: masterAgentContextResource
    .optional()
    .describe(
      'The page the operator is on. Sent as a short note to the turn\'s router so "this flow" resolves without asking.',
    ),
})

export const listMasterAgentSessionsRequest = z.object({
  q: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Case-insensitive keyword; only sessions with a matching message are listed. Omit to list every session.",
    ),
  cursor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("`nextCursor` from the previous page. Omit for the newest page."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Page size, default 20, maximum 50."),
})

export const masterAgentSessionSummaryResource = z.object({
  sessionId: z.string(),
  lastMessageAt: z
    .date()
    .describe("Activity time of the session's newest message."),
  status: masterAgentMessageStatuses.describe(
    "Status of the session's newest message: `pending` while its turn runs.",
  ),
  preview: z.string().describe("Text of the newest message, for the list."),
  pendingActionCount: z
    .number()
    .int()
    .describe("Approvals this session is waiting on."),
})

export const listMasterAgentSessionsResponse = z.object({
  sessions: z.array(masterAgentSessionSummaryResource),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as `cursor` for the next page; null on the last page."),
})

export const masterAgentPendingActionCountResource = z.object({
  count: z
    .number()
    .int()
    .describe(
      "Pending approvals in the caller's own sessions; the chat launcher's badge.",
    ),
})

export const masterAgentSessionIdParam = z.object({
  sessionId: z
    .string()
    .trim()
    .min(1)
    .describe("Session id returned by `masterAgent.sendMessage`."),
})

export const masterAgentMessageResource = z.object({
  id: z.string(),
  role: masterAgentMessageRoles.describe(
    "`user` for the member's message, `assistant` for the agent's reply.",
  ),
  content: z
    .string()
    .describe("Message text. Empty while an assistant turn is still running."),
  status: masterAgentMessageStatuses.describe(
    "`pending` while the agent runs, then `completed` or `failed`.",
  ),
  createdAt: z.date(),
  trace: masterAgentTurnTraceSchema
    .nullable()
    .describe(
      "The turn's full trace: the conversation the model saw, every tool call with its arguments and result or error, model/provider, prompt version, token usage, step count, duration and errors. Null for user turns. Tool results are capped (8 KiB each, 256 KiB per trace) and credential-shaped values are redacted before the row is written.",
    ),
})

export const masterAgentPendingActionResource = z.object({
  id: z
    .string()
    .describe(
      "Pending action id; confirm or reject it with `masterAgent.confirmPendingAction` / `masterAgent.rejectPendingAction`.",
    ),
  operationId: z
    .string()
    .describe(
      "Catalog operation waiting for approval, e.g. `broadcasts.schedule`.",
    ),
  toolName: z.string(),
  args: z
    .unknown()
    .describe("Exact arguments the agent proposed — confirmed verbatim."),
  policy: masterAgentHitlPolicies.describe(
    "Why approval is required: outbound reach, destructive effect, or a diff review.",
  ),
  currentState: z
    .unknown()
    .nullable()
    .describe(
      "Snapshot of the resource before the change, when a read operation exists; compare it against `args` before deciding.",
    ),
  status: masterAgentPendingActionStatuses.describe(
    "`pending` until a human confirms or rejects it; unclaimed rows expire after 24h or when the session receives a new message.",
  ),
  result: z
    .unknown()
    .nullable()
    .describe(
      "API response of the confirmed execution, or the failure detail.",
    ),
  resourcePath: z
    .string()
    .nullable()
    .describe(
      "Resource hint (`<resource>/<id>`) for opening the resource's edit page in the builder UI; null when the operation names no single resource.",
    ),
  expiresAt: z.date(),
  createdAt: z.date(),
})

export const masterAgentSessionResource = z.object({
  sessionId: z.string(),
  status: masterAgentMessageStatuses.describe(
    "Status of the latest assistant turn: `pending` while it runs.",
  ),
  messages: z.array(masterAgentMessageResource),
  pendingActions: z
    .array(masterAgentPendingActionResource)
    .describe(
      "Actions the agent proposed that are waiting for human approval.",
    ),
})

export type MasterAgentSessionResource = z.infer<
  typeof masterAgentSessionResource
>

export const masterAgentConfigResource = z.object({
  configured: z
    .boolean()
    .describe("False until the workspace saves its first configuration."),
  enabled: z.boolean(),
  autoApproveDiff: z
    .boolean()
    .describe(
      "When true, `confirm_diff` operations run without waiting for approval; outbound and destructive operations always wait.",
    ),
  prompt: z.string().nullable(),
  llmModels: z
    .array(z.unknown())
    .describe(
      "AI provider models the agent replies with, in fallback order. Empty = the workspace LLM default.",
    ),
  classifyModels: z
    .array(z.unknown())
    .describe(
      "AI provider models the agent's router classifies with, in fallback order. Empty = the workspace Classify default.",
    ),
  effectiveLlmModels: z
    .array(z.unknown())
    .describe(
      "Reply models after resolution: the agent's own list, else the workspace LLM default.",
    ),
  effectiveClassifyModels: z
    .array(z.unknown())
    .describe(
      "Classify models after resolution: the agent's own list, else the workspace Classify default.",
    ),
})

export const updateMasterAgentConfigRequest = z.object({
  enabled: z
    .boolean()
    .describe("Master switch: the agent only answers turns while this is on."),
  autoApproveDiff: z
    .boolean()
    .describe(
      "When true, `confirm_diff` operations run without waiting for approval; outbound and destructive operations always wait.",
    ),
  prompt: z
    .string()
    .trim()
    .max(10_000)
    .nullable()
    .describe(
      "Extra instructions appended after the built-in system prompt. Null clears them.",
    ),
  llmModels: aiAgentProviderModels.describe(
    "Reply models in fallback order, using the workspace's connected AI integrations. Empty = inherit the workspace LLM default.",
  ),
  classifyModels: aiAgentProviderModels.describe(
    "Router/classify models in fallback order. Empty = inherit the workspace Classify default.",
  ),
})

export const masterAgentActionIdParam = z.object({
  actionId: z.string().trim().min(1).describe("Pending action id."),
})

export const decideMasterAgentPendingActionResponse = z.object({
  id: z.string(),
  status: masterAgentPendingActionStatuses.describe(
    "`approved` also means the stored call was executed (check `result`); `failed` means the approval ran but the API rejected it.",
  ),
  result: z.unknown().nullable(),
})
