import { aiTimeouts } from "@inboxos.io/ai"
import {
  aiDefaultsService,
  masterAgentService,
  workspaceService,
} from "@inboxos.io/business"
import {
  MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
  scrubMasterAgentPayload,
} from "@inboxos.io/business/master-agent/trace"
import type {
  AIAgentProviderModels,
  MasterAgentTurnTraceError,
} from "@inboxos.io/database/partials"
import type { AIJobProcessMasterAgent } from "@inboxos.io/worker-config"
import { generateText, isStepCount, Output, tool } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import { createReplyModel, getProviderName } from "../../lib/ai/reply-model"
import { logger } from "../../lib/logger"
import { findCatalogToolByName } from "../../lib/master-agent/catalog"
import {
  buildMasterAgentHistory,
  buildMasterAgentInstructions,
} from "../../lib/master-agent/context"
import {
  guardMasterAgentOutput,
  safeMasterAgentOutputFallback,
} from "../../lib/master-agent/output-guard"
import {
  decideMasterAgentRoute,
  type MasterAgentClassifyFn,
  masterAgentRouteSchema,
  offTopicReply,
} from "../../lib/master-agent/router"
import {
  inspectCatalogTool,
  type MasterAgentTurnContext,
  readGuide,
  runCatalogTool,
  searchCatalogTools,
} from "../../lib/master-agent/run"
import {
  createTurnToolPolicy,
  type TurnToolPolicy,
} from "../../lib/master-agent/tool-policy"
import { toTraceSteps } from "../../lib/master-agent/trace"
import {
  MAX_UNTRUSTED_SINGLE_RESOURCE_RESULT_BYTES,
  MAX_UNTRUSTED_TOOL_RESULT_BYTES,
  markUntrustedToolResult,
  wrapOperationalGuide,
} from "../../lib/untrusted-content"

/**
 * Discovery plus several mutations can chain inside one request — a Zoom
 * summary turn typically searches, reads one guide, drafts, then schedules.
 * Twelve steps leaves slack for two mistakes before the ceiling truncates it.
 */
const MASTER_AGENT_MAX_STEPS = 12
const MASTER_AGENT_SYNTHESIS_TIMEOUT_MS = 45_000
const MASTER_AGENT_SYNTHESIS_PROMPT =
  "You finished tool calls without a final reply. Answer the operator now in their language using only the tool results already gathered above. Do not attempt any further tool calls. If something is still incomplete, state clearly what was completed and what remains."

const describeEmptyReply = (
  finishReason: string | undefined,
  stepCount: number,
  synthesisFailed: boolean,
): string => {
  const details = [
    finishReason ? `finishReason: ${finishReason}` : null,
    `steps: ${stepCount}`,
    synthesisFailed ? "synthesis returned empty text" : null,
  ]
    .filter(Boolean)
    .join(", ")
  return `Model returned an empty reply (${details}).`
}

/**
 * Chỉ mở trần 256 KB cho thao tác đọc đơn `aiAgents.get` để Master Agent sửa
 * trọn vẹn prompt dài; `create`/`update` không cần echo lại toàn bộ payload.
 * Ngân sách tổng mỗi lượt cũng giới hạn bằng `MAX_TURN_LARGE_TOOL_RESULT_BYTES`
 * để nhiều lần đọc liên tiếp trong một lượt không tràn context window.
 */
const LARGE_RESULT_OPERATION_IDS = new Set(["aiAgents.get"])
const MAX_TURN_LARGE_TOOL_RESULT_BYTES =
  MAX_UNTRUSTED_SINGLE_RESOURCE_RESULT_BYTES

type LargeResultBudget = {
  remainingBytes: number
}

const getLargeResultOperationId = (toolName: string): string | null => {
  const operationId = findCatalogToolByName(toolName)?.operationId
  return operationId && LARGE_RESULT_OPERATION_IDS.has(operationId)
    ? operationId
    : null
}

/**
 * Runtime workspace data (call_tool responses, API errors) is redacted first,
 * then fenced and capped. The redaction is the trace's own scrubber: an
 * auto-approved create-channel response carries a live one-time token, and
 * once the payload is a string the key-based scrubber can no longer spot it —
 * so it never becomes a string unredacted. The trace write scrubs again
 * (idempotent) for the stored copy.
 */
const redactedToolResult = (
  toolName: string,
  value: unknown,
  maxBytes?: number,
): string =>
  markUntrustedToolResult(scrubMasterAgentPayload(value), {
    toolName,
    maxBytes,
  })

/**
 * Catalog metadata (search hits, an operation's inputSchema, a guide error) is
 * fenced and capped but never redacted: it is the public API's own schema, and
 * the trace scrubber would rewrite legitimate property names such as
 * `password`, `apiKey`, `accessToken` or `clientSecret` to `[redacted]`, wiping
 * the schema inspect_tool exists to return.
 */
const catalogToolResult = (toolName: string, value: unknown): string =>
  markUntrustedToolResult(value, { toolName })

/**
 * The meta-tools are the whole toolbox: the catalog behind them is the
 * workspace's public API, so the agent can do everything the API can do
 * without hundreds of per-resource tool definitions. Policy enforcement
 * (confirm/approve) lives inside `runCatalogTool`, never in the model.
 */
const buildMetaTools = (
  context: MasterAgentTurnContext,
  toolPolicy: TurnToolPolicy,
  largeResultBudget: LargeResultBudget,
) => ({
  search_tools: tool({
    description:
      "Search the workspace's API catalog for the operation you need. Use one action plus one resource in the query (e.g. 'create broadcast', 'update contact'). Returns the exact tool names to pass to call_tool.",
    inputSchema: z.object({
      query: z.string().describe("The capability you are looking for"),
    }),
    execute: async ({ query }) =>
      catalogToolResult("search_tools", await searchCatalogTools(query)),
  }),
  inspect_tool: tool({
    description:
      "Inspect one catalog operation by the exact name search_tools returned. Always use this before call_tool when the operation has arguments: it returns the full inputSchema, usage description, HTTP method/path and approval policy.",
    inputSchema: z.object({
      name: z.string().describe("Exact tool name returned by search_tools"),
    }),
    execute: async ({ name }) =>
      catalogToolResult("inspect_tool", await inspectCatalogTool(name)),
  }),
  call_tool: tool({
    description:
      "Execute an operation from the catalog by the exact name search_tools returned. Arguments must match the inputSchema returned by inspect_tool. Some actions need human approval: when the result says the action is pending, report that to the user and stop — do not retry the same operation in this turn.",
    inputSchema: z.object({
      name: z.string().describe("Exact tool name returned by search_tools"),
      arguments: z
        .record(z.string(), z.unknown())
        .describe("Flat arguments object matching the operation's inputSchema"),
    }),
    execute: async ({ name, arguments: args }) => {
      const normalizedArgs = args ?? {}
      const policyDecision = toolPolicy.checkCall(name, normalizedArgs)
      if (!policyDecision.allowed) {
        logger.warn(
          {
            workspaceId: context.workspaceId,
            sessionId: context.sessionId,
            messageId: context.messageId,
            toolName: name,
            reason: policyDecision.reason,
          },
          "[master-agent] tool policy blocked call_tool",
        )
        return {
          status: "blocked_by_policy",
          reason: policyDecision.reason,
          message: policyDecision.message,
        }
      }
      let outcome: Awaited<ReturnType<typeof runCatalogTool>>
      try {
        outcome = await runCatalogTool(context, name, normalizedArgs)
      } catch (error) {
        toolPolicy.releaseCall(name, normalizedArgs)
        throw error
      }
      toolPolicy.recordOutcome(name, normalizedArgs, outcome)
      if (outcome.kind === "pending") {
        // Harness status, not workspace data: the model must obey it, so it is
        // deliberately not wrapped as untrusted content.
        return {
          status: "pending_approval",
          actionId: outcome.actionId,
          message: `The operation ${outcome.operationId} needs human approval and has NOT been executed. The user can review and confirm it in the chat. Do not call this operation again in this turn.`,
        }
      }
      if (outcome.kind === "error") {
        // API error bodies are workspace data too (and may be huge): the whole
        // message is redacted, marked and capped like any other tool result.
        return redactedToolResult("call_tool", { error: outcome.message })
      }
      const largeOperationId = getLargeResultOperationId(name)
      const maxBytes = largeOperationId
        ? Math.max(
            MAX_UNTRUSTED_TOOL_RESULT_BYTES,
            largeResultBudget.remainingBytes,
          )
        : undefined
      const wrapped = redactedToolResult("call_tool", outcome.body, maxBytes)
      if (largeOperationId) {
        const resultBytes = Buffer.byteLength(wrapped, "utf8")
        largeResultBudget.remainingBytes = Math.max(
          0,
          largeResultBudget.remainingBytes - resultBytes,
        )
        if (resultBytes > MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES) {
          logger.info(
            {
              workspaceId: context.workspaceId,
              sessionId: context.sessionId,
              messageId: context.messageId,
              operationId: largeOperationId,
              resultBytes,
              maxBytes,
              remainingLargeResultBytes: largeResultBudget.remainingBytes,
              traceMaxBytes: MASTER_AGENT_TRACE_MAX_TOOL_RESULT_BYTES,
            },
            "[master-agent] large tool result delivered beyond trace DB cap",
          )
        }
      }
      return wrapped
    },
  }),
  get_guide: tool({
    description:
      "Read the operational guide for a resource group before your first mutation on it: contacts-and-pipelines, flows-and-automation, inbox-and-handover, or overview.",
    inputSchema: z.object({
      name: z.string().describe("Guide name"),
    }),
    execute: ({ name }) => {
      const guide = readGuide(name)
      // A real guide is the product's own checklist, the same class as the one
      // the router preloads: trusted operational reference. An unknown-name
      // error echoes caller input, so it stays untrusted and capped.
      return "content" in guide
        ? wrapOperationalGuide({ name, content: guide.content })
        : catalogToolResult("get_guide", guide)
    },
  }),
})

/**
 * The router's model call: the same provider-fallback loop the reply runs,
 * with the turn's classify models. Returns the parsed object the route schema
 * describes, or throws so the router fails open to `operate`.
 */
const buildClassifyFn = (props: {
  workspaceId: string
  models: AIAgentProviderModels
}): MasterAgentClassifyFn | null => {
  if (props.models.length === 0) {
    return null
  }
  return async ({ instructions, prompt, abortSignal }) => {
    let lastError: unknown = null
    for (const providerInfo of props.models) {
      const modelConfig = await createReplyModel({
        workspaceId: props.workspaceId,
        providerInfo,
        requireAutoReply: false,
      })
      if (!modelConfig) {
        continue
      }
      try {
        const result = await generateText({
          model: modelConfig.model,
          instructions,
          prompt,
          temperature: 0,
          output: Output.object({ schema: masterAgentRouteSchema }),
          abortSignal,
        })
        return result.output
      } catch (error) {
        lastError = error
        logger.warn(
          {
            err: normalizeError(error),
            workspaceId: props.workspaceId,
            provider: getProviderName(providerInfo),
          },
          "[master-agent] classify provider failed, trying the next one",
        )
      }
    }
    throw lastError ?? new Error("No classify model could run")
  }
}

/**
 * Runs one Master Agent turn: the chat's own history is the prompt and the
 * catalog meta-tools the only actions it can take. Every write the agent
 * performs goes through the public API over HTTP with a short-lived internal
 * credential — this file never touches the database for anything but the
 * turn's own message rows. The reply is written back into the pending
 * assistant row, so the session read returns it without a second history
 * record.
 */
export async function processMasterAgent(
  data: AIJobProcessMasterAgent["data"],
): Promise<void> {
  const { workspaceId, sessionId, messageId } = data

  const startedAt = Date.now()
  // Collected as the turn runs so the failure paths (no model, every provider
  // failing, a crash) still store what happened: the trace is written for
  // every branch, never only for a successful reply.
  const providerErrors: MasterAgentTurnTraceError[] = []
  let traceMessages: Array<{ role: string; content: string }> = []
  // Kept outside the try so the crash path's trace still says which route the
  // turn had taken before it died.
  let turnRoute: { name: string; decidedBy: string } | null = null
  const traceBase = () => ({
    messages: traceMessages,
    durationMs: Date.now() - startedAt,
    errors: [...providerErrors],
  })

  try {
    const session = await masterAgentService.getSession({
      workspaceId,
      sessionId,
      // The job carries no viewer: it runs the turn it was handed.
      asSystem: true,
      // Each assistant turn's trace is what an over-budget history is
      // summarized from (CB-40), so the turn read loads it.
      withTrace: true,
    })

    // History stops at this turn's own row: a follow-up sent while this job was
    // queued must not be answered by it (and must not be answered twice when
    // its own job runs).
    const turnIndex = session.messages.findIndex(
      (message) => message.id === messageId,
    )
    const history =
      turnIndex === -1 ? session.messages : session.messages.slice(0, turnIndex)
    // Layered budget: the newest messages are kept whole, older turns collapse
    // into one trace-built summary instead of being cut mid-message.
    const messages = buildMasterAgentHistory({ messages: history })
    traceMessages = messages.map((message) => ({
      role: message.role,
      content:
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content),
    }))

    const config = await masterAgentService.getConfig({ workspaceId })
    // SAFETY: `MasterAgentConfig.llmModels` is an untyped jsonb array column;
    // its rows are written only by `upsertConfig` from a zod-validated
    // `aiAgentProviderModels` payload, so the stored shape is that union.
    const models = await aiDefaultsService.resolveModels({
      workspaceId,
      kind: "llm",
      override: (config?.llmModels ?? []) as unknown as AIAgentProviderModels,
    })
    if (!(config?.enabled && models.length > 0)) {
      await masterAgentService.completeTurn({
        workspaceId,
        messageId,
        content: "",
        status: "failed",
        trace: {
          ...traceBase(),
          steps: [],
          errors: [
            ...providerErrors,
            {
              message:
                "The Master Agent is not configured or disabled for this workspace.",
            },
          ],
        },
      })
      logger.warn(
        { workspaceId, sessionId },
        "[master-agent] agent not configured or disabled; turn failed",
      )
      return
    }

    const turnContext: MasterAgentTurnContext = {
      workspaceId,
      sessionId,
      messageId,
      memberId: data.memberId ?? null,
      tokenId: data.tokenId ?? null,
      autoApproveDiff: config.autoApproveDiff,
    }

    // One cheap classify call decides whether this turn needs the catalog at
    // all. It never decides approvals: HITL stays server-side in the catalog.
    // SAFETY: `MasterAgentConfig.classifyModels` is an untyped jsonb array that
    // only `upsertConfig` writes, from a zod-validated `aiAgentProviderModels`.
    const classifyModels = await aiDefaultsService.resolveModels({
      workspaceId,
      kind: "classify",
      override: (config.classifyModels ??
        []) as unknown as AIAgentProviderModels,
    })
    const decision = await decideMasterAgentRoute({
      classify: buildClassifyFn({ workspaceId, models: classifyModels }),
      history: messages.map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: typeof message.content === "string" ? message.content : "",
      })),
      context: data.context ?? null,
    })
    turnRoute = { name: decision.route, decidedBy: decision.decidedBy }
    logger.info(
      {
        workspaceId,
        sessionId,
        route: decision.route,
        decidedBy: decision.decidedBy,
        guideGroup: decision.guideGroup,
      },
      "[master-agent] route decided",
    )

    if (decision.route === "off_topic") {
      // No model call at all: that is the point of the route.
      const workspace = await workspaceService.findById({ id: workspaceId })
      await masterAgentService.completeTurn({
        workspaceId,
        messageId,
        content: offTopicReply(workspace.language),
        status: "completed",
        trace: {
          ...traceBase(),
          route: { name: decision.route, decidedBy: decision.decidedBy },
          steps: [],
        },
      })
      return
    }

    const chatMode = decision.route === "chat"
    const guide =
      decision.guideGroup === null ? null : readGuide(decision.guideGroup)
    const instructions = buildMasterAgentInstructions({
      configPrompt: config.prompt,
      now: new Date(),
      chatMode,
      pageContext: data.context ?? null,
      guide:
        decision.guideGroup && guide && "content" in guide
          ? { group: decision.guideGroup, content: guide.content }
          : null,
    })
    const toolPolicy = createTurnToolPolicy()
    const largeResultBudget: LargeResultBudget = {
      remainingBytes: MAX_TURN_LARGE_TOOL_RESULT_BYTES,
    }
    const tools = chatMode
      ? undefined
      : buildMetaTools(turnContext, toolPolicy, largeResultBudget)

    type AttemptTrace = {
      steps: ReturnType<typeof toTraceSteps>
      usage: unknown
      model: string
      provider: string
    }
    let replyText: string | null = null
    let replyTrace: AttemptTrace | null = null
    let lastAttemptTrace: AttemptTrace | null = null
    for (const providerInfo of models) {
      const modelConfig = await createReplyModel({
        workspaceId,
        providerInfo,
        requireAutoReply: false,
      })
      if (!modelConfig) {
        continue
      }
      const providerName = getProviderName(providerInfo)
      try {
        const result = await generateText({
          model: modelConfig.model,
          instructions,
          messages,
          ...(tools
            ? {
                tools,
                stopWhen: isStepCount(MASTER_AGENT_MAX_STEPS),
              }
            : {}),
          abortSignal: AbortSignal.timeout(aiTimeouts.aiTotal),
        })
        let finalText = result.text.trim()
        let collectedSteps = toTraceSteps(result.steps)
        let synthesisFailed = false
        const responseMessages = Array.isArray(result.response?.messages)
          ? result.response.messages
          : []
        const hasToolSteps = (result.steps ?? []).some(
          (step) => step.toolCalls.length > 0,
        )
        const shouldSynthesize =
          !finalText &&
          Boolean(tools) &&
          responseMessages.length > 0 &&
          (hasToolSteps ||
            (result.steps?.length ?? 0) >= MASTER_AGENT_MAX_STEPS ||
            result.finishReason === "tool-calls")

        if (shouldSynthesize) {
          try {
            const synthesis = await generateText({
              model: modelConfig.model,
              instructions,
              messages: [
                ...messages,
                ...responseMessages,
                { role: "user", content: MASTER_AGENT_SYNTHESIS_PROMPT },
              ],
              abortSignal: AbortSignal.timeout(
                Math.min(aiTimeouts.aiTotal, MASTER_AGENT_SYNTHESIS_TIMEOUT_MS),
              ),
            })
            finalText = synthesis.text.trim()
            collectedSteps = [
              ...collectedSteps,
              ...toTraceSteps(synthesis.steps),
            ]
            if (!finalText) {
              synthesisFailed = true
            }
          } catch (synthesisError) {
            synthesisFailed = true
            const normalizedSynthesis = normalizeError(synthesisError)
            providerErrors.push({
              provider: providerName,
              model: providerInfo.model,
              message: `Synthesis failed: ${normalizedSynthesis.message}`,
            })
            logger.warn(
              {
                err: normalizedSynthesis,
                workspaceId,
                sessionId,
                provider: providerName,
                model: providerInfo.model,
              },
              "[master-agent] synthesis call failed after empty reply",
            )
          }
        }

        const attemptTrace = {
          steps: collectedSteps,
          usage: result.usage,
          model: providerInfo.model,
          provider: providerName,
        }
        lastAttemptTrace = attemptTrace

        if (finalText) {
          replyText = finalText
          replyTrace = attemptTrace
          break
        }

        const emptyMessage = describeEmptyReply(
          result.finishReason,
          result.steps?.length ?? 0,
          synthesisFailed,
        )
        providerErrors.push({
          provider: providerName,
          model: providerInfo.model,
          message: emptyMessage,
        })
        logger.warn(
          {
            workspaceId,
            sessionId,
            provider: providerName,
            model: providerInfo.model,
            finishReason: result.finishReason,
            stepCount: result.steps?.length ?? 0,
            synthesisFailed,
          },
          "[master-agent] provider returned empty text, trying the next one",
        )
      } catch (error) {
        const normalized = normalizeError(error)
        providerErrors.push({
          provider: providerName,
          model: providerInfo.model,
          message: normalized.message,
        })
        logger.warn(
          {
            err: normalized,
            workspaceId,
            sessionId,
            provider: providerName,
          },
          "[master-agent] provider failed, trying the next one",
        )
      }
    }

    const effectiveTrace = replyTrace ?? lastAttemptTrace
    let finalContent = ""
    if (replyText) {
      const guarded = guardMasterAgentOutput(replyText, {
        workspaceId,
        sessionId,
        messageId,
      })
      if (guarded.flags.includes("empty_fallback")) {
        const workspace = await workspaceService
          .findById({ id: workspaceId })
          .catch((error: unknown) => {
            logger.warn(
              {
                err: normalizeError(error),
                workspaceId,
                sessionId,
                messageId,
              },
              "[master-agent] failed to load workspace language for output guard fallback",
            )
            return null
          })
        finalContent = safeMasterAgentOutputFallback(workspace?.language)
      } else {
        finalContent = guarded.text
      }
    }
    await masterAgentService.completeTurn({
      workspaceId,
      messageId,
      content: finalContent,
      status: replyText ? "completed" : "failed",
      trace: {
        ...traceBase(),
        route: { name: decision.route, decidedBy: decision.decidedBy },
        model: effectiveTrace?.model ?? null,
        provider: effectiveTrace?.provider ?? null,
        steps: effectiveTrace?.steps ?? [],
        usage: effectiveTrace?.usage ?? null,
      },
    })
  } catch (error) {
    // Mark the turn before the job retries: a client polling the session sees
    // `failed` instead of `pending` forever if every attempt dies here.
    await masterAgentService.completeTurn({
      workspaceId,
      messageId,
      content: "",
      status: "failed",
      trace: {
        ...traceBase(),
        route: turnRoute,
        steps: [],
        errors: [...providerErrors, { message: normalizeError(error).message }],
      },
    })
    throw error
  }
}
