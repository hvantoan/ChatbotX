import {
  aiProviderAttemptTimeouts,
  helpTexts,
  processStreamingText,
  toolPrefixes,
  toStepSeparatedTextStream,
} from "@inboxos.io/ai"
import {
  aiContextService,
  aiIntegrationService,
  appendFabricationGuard,
  appendKnowledgeBaseGuard,
  appendToolOutputGuard,
  createAIModelInstance,
  createOpenaiCompatibleModelInstance,
  getAIToolset,
  McpClient,
  normalizeMcpContent,
} from "@inboxos.io/ai/server"
import {
  aiDefaultsService,
  integrationOpenaiCompatibleService,
} from "@inboxos.io/business"
import type {
  AIAgentModelConfig,
  AIAgentOpenaiCompatibleProviderModel,
  AIAgentProvider,
  AIAgentProviderModel,
  AIAgentProviderModels,
} from "@inboxos.io/database/partials"
import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@inboxos.io/database/types"
import { contactVariableService } from "@inboxos.io/variables"
import { isStepCount, type ModelMessage, streamText, type ToolSet } from "ai"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../../lib/logger"
import {
  type AgentToolStats,
  createAgentToolStatsCollector,
} from "./agent-tool-stats"
import { logProviderAttempt } from "./provider-attempt-logger"
import {
  excludeUnhealthyProviders,
  providerHealthKeyOf,
} from "./provider-health"
import {
  classifyProviderError,
  type ProviderErrorClassification,
  runProviderWithRetry,
} from "./provider-retry"
import { capProviderAttempts, didStreamFinish } from "./reply-chain-guard"
import { createMcpTokenResolver } from "./resolve-mcp-token"

export type ReplyByAIProps = {
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  messages: ModelMessage[]
  aiAgent: AIAgentModel
  summary?: string
  preferredProvider?: AIAgentProvider
  preferredModel?: AIAgentModelConfig
  /** The inbox user who sent the running flow, for `{{admin_name}}` in the prompt. */
  sentByUserId?: string
  /** Test seam for CB-77's per-provider backoff; defaults to a real timer. */
  retrySleep?: (ms: number) => Promise<void>
}

export type ReplyByAIExecutionResult = {
  responded: boolean
  provider: AIAgentProvider | "openaiCompatible"
  modelId: string
  usedFallbackText: boolean
  fullText: string
  toolStats: AgentToolStats
}

export async function runAIAgentRunner(
  props: ReplyByAIProps,
): Promise<null | ReplyByAIExecutionResult> {
  const { aiAgent, preferredModel, preferredProvider } = props
  // An agent's own list wins; an empty one inherits the workspace LLM default.
  const providers = await aiDefaultsService.resolveModels({
    workspaceId: aiAgent.workspaceId,
    kind: "llm",
    override: aiAgent.models as AIAgentProviderModels,
  })
  let providersToRun = providers

  if (preferredModel) {
    providersToRun = [preferredModel]
  } else if (preferredProvider) {
    providersToRun = providers.filter(
      (providerInfo) =>
        isNativeProviderModel(providerInfo) &&
        providerInfo.provider === preferredProvider,
    )
  }

  providersToRun = await excludeUnhealthyProviders({
    workspaceId: aiAgent.workspaceId,
    providers: providersToRun,
  })

  const attempts = capProviderAttempts(
    providersToRun,
    {
      conversationId: props.conversation.id,
      logPrefix: "[ai-agent-runner]",
      workspaceId: props.conversation.workspaceId,
    },
    (providerInfo) =>
      createAgentModel({
        conversationId: props.conversation.id,
        providerInfo,
        workspaceId: props.conversation.workspaceId,
      }),
  )

  let mcpToolCallCount = 0
  const { tools, cleanup } = await getAIToolset({
    workspaceId: aiAgent.workspaceId,
    tools: aiAgent.tools,
    toolPrefixes: {
      file: toolPrefixes.enum.file,
      fn: toolPrefixes.enum.fn,
      mcp: toolPrefixes.enum.mcp,
      sys: toolPrefixes.enum.sys,
    },
    fileSearch: {
      fileSearchDescription: helpTexts.fileSearchDescription,
      fileSearchQueryDescription: helpTexts.fileSearchQueryDescription,
      fileSearchNoResult: helpTexts.fileSearchNoResult,
      fileSearchFoundPrefix: helpTexts.fileSearchFoundPrefix,
    },
    mcp: {
      McpClient,
      normalizeMcpContent,
      resolveToken: createMcpTokenResolver(props.conversation.workspaceId),
    },
    onMcpToolCall: () => {
      mcpToolCallCount += 1
    },
  })

  try {
    for await (const attempt of attempts) {
      const { index, provider: providerInfo, resolution: model } = attempt
      const provider = getProviderName(providerInfo)
      const hasCommittedExternalToolEffect = () => mcpToolCallCount > 0

      // CB-77: the same provider is retried before the next one is used, so a
      // single transient failure no longer discards an agent's backup models.
      const retry = await runProviderWithRetry<ReplyByAIExecutionResult>({
        conversationId: props.conversation.id,
        workspaceId: props.conversation.workspaceId,
        provider,
        providerIndex: index,
        providerKey: providerHealthKeyOf(providerInfo),
        logPrefix: "[ai-agent-runner]",
        sleep: props.retrySleep,
        attempt: async ({ retryAttempt }) => {
          const attemptStartedAt = Date.now()
          // Rewritten by `runAIReplyInternal` with the real failure cause.
          const failure: ProviderErrorClassification = {
            retryable: true,
            reason: "empty_completion",
          }
          const result = await runAIReplyInternal(
            props,
            providerInfo,
            tools,
            model,
            hasCommittedExternalToolEffect,
            failure,
          )
          const durationMs = Date.now() - attemptStartedAt
          logProviderAttempt(
            logger,
            durationMs,
            {
              conversationId: props.conversation.id,
              workspaceId: props.conversation.workspaceId,
              agentId: props.aiAgent.id,
              provider,
              providerIndex: index,
              retryAttempt,
              configuredProviderCount: providersToRun.length,
              durationMs,
              responded: Boolean(result?.responded),
            },
            "[ai-agent-runner] fallback chain provider attempt",
          )
          if (result?.responded) {
            return { status: "success", value: result }
          }
          // An MCP tool that already started may have written externally; no
          // attempt may repeat it.
          if (hasCommittedExternalToolEffect()) {
            return { status: "stop", value: result ?? undefined }
          }
          return failure.retryable
            ? { status: "retry", reason: failure.reason }
            : { status: "next-provider", reason: failure.reason }
        },
        beforeRetry: async () =>
          hasCommittedExternalToolEffect()
            ? { abort: "side_effect" }
            : { continue: true },
      })

      if (retry.status === "success") {
        return retry.value
      }
      if (retry.status === "stopped") {
        return retry.value ?? null
      }
    }
  } finally {
    await cleanup()
  }

  return null
}

async function runAIReplyInternal(
  props: ReplyByAIProps,
  providerInfo: AIAgentModelConfig,
  tools: ToolSet,
  model: NonNullable<Awaited<ReturnType<typeof createAgentModel>>>,
  hasCommittedExternalToolEffect: () => boolean,
  /** Filled in by the failure branches so the retry loop can classify them. */
  failure: ProviderErrorClassification,
): Promise<null | ReplyByAIExecutionResult> {
  const { conversation, messages, aiAgent } = props
  const provider = getProviderName(providerInfo)
  // Every attempt owns its controller and budget, cleaned up below.
  const attemptController = new AbortController()
  const attemptTimeoutId = setTimeout(
    () => attemptController.abort(),
    aiProviderAttemptTimeouts.totalMs,
  )
  let hasToolActivity = () => false
  let collectToolStats = (): AgentToolStats => ({
    steps: 0,
    toolCallsCount: 0,
    toolResultsCount: 0,
    toolErrorsCount: 0,
    toolNames: [],
    finishReasons: [],
  })
  try {
    const selectedModelId = providerInfo.model
    const variables = await contactVariableService.getAll({
      contactId: conversation.contactId,
      contactInbox: props.contactInbox,
      conversation,
      sentByUserId: props.sentByUserId,
    })
    const promptBase = aiAgent.prompt
      ? await contactVariableService.replaceAll({
          text: aiAgent.prompt,
          variables,
        })
      : ""
    const completePrompt = props.summary
      ? `Conversation Context: ${props.summary}\n\n${promptBase}`
      : promptBase

    const systemPrompt = appendKnowledgeBaseGuard(
      appendFabricationGuard(appendToolOutputGuard(completePrompt), tools),
      tools,
    )

    const toolStats = createAgentToolStatsCollector({
      conversationId: conversation.id,
      logPrefix: "ai-agent-runner",
      modelId: selectedModelId,
      provider,
      workspaceId: conversation.workspaceId,
    })
    // Assigned outside the happy path so the failure branch can still report
    // tool activity for diagnostics. Only MCP execution commits the chain here:
    // built-in runner tools execute without send/write/handoff executors.
    hasToolActivity = () => toolStats.hasToolActivity()
    collectToolStats = () => toolStats.toToolStats()

    const hasTools = Object.keys(tools).length > 0
    const result = await streamText({
      model,
      instructions: systemPrompt,
      messages,
      maxOutputTokens: aiAgent.maxOutputTokens,
      temperature: aiAgent.temperature,
      tools,
      toolChoice: hasTools ? "auto" : "none",
      stopWhen: isStepCount(5),
      timeout: {
        totalMs: aiProviderAttemptTimeouts.totalMs,
        stepMs: aiProviderAttemptTimeouts.stepMs,
        firstChunkMs: aiProviderAttemptTimeouts.firstChunkMs,
        chunkMs: aiProviderAttemptTimeouts.chunkMs,
      },
      // Failover is explicit here: the AI SDK's own retries would spend the
      // same provider's budget again before the next provider is tried.
      maxRetries: 0,
      onStepEnd: toolStats.onStepEnd,
      onToolExecutionEnd: toolStats.onToolExecutionEnd,
      abortSignal: attemptController.signal,
    })

    const { fullText } = await processStreamingText(
      toStepSeparatedTextStream(result.stream),
      async () => {
        // noop: fullText is accumulated internally, no message to send
      },
      { sendParts: false },
    ).catch((streamError) => {
      const normalizedError = normalizeError(streamError)
      logger.error(
        {
          err: normalizedError,
          provider,
          modelId: selectedModelId,
          conversationId: conversation.id,
        },
        "[ai-agent-runner] processStreamingText threw error",
      )
      return { fullText: "" }
    })

    const streamFinished = await didStreamFinish(result.finishReason)
    const completedFullText = streamFinished ? fullText : ""
    if (!streamFinished && fullText) {
      logger.warn(
        {
          provider,
          modelId: selectedModelId,
          conversationId: conversation.id,
        },
        "[ai-agent-runner] timed-out provider stream discarded before failover",
      )
    }

    if (completedFullText) {
      await aiContextService.appendHistory({
        conversationId: conversation.id,
        newMessages: [
          {
            message: {
              role: "assistant",
              content: completedFullText,
            },
            createdAt: Date.now(),
          },
        ],
      })

      return {
        responded: true,
        provider,
        modelId: selectedModelId,
        usedFallbackText: false,
        fullText: completedFullText,
        toolStats: toolStats.toToolStats(),
      }
    }

    if (hasCommittedExternalToolEffect()) {
      return {
        responded: true,
        provider,
        modelId: selectedModelId,
        usedFallbackText: false,
        fullText: "",
        toolStats: toolStats.toToolStats(),
      }
    }

    return null
  } catch (error) {
    const normalizedError = normalizeError(error)
    // A permanent failure (bad key, missing model) is not worth a 125s backoff.
    const classification = classifyProviderError(error)
    failure.retryable = classification.retryable
    failure.reason = classification.reason
    logger.error(
      {
        err: normalizedError,
        provider,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
        hasToolActivity: hasToolActivity(),
        retryable: classification.retryable,
        reason: classification.reason,
      },
      "[ai-agent-runner] runAIReplyInternal failed",
    )
    // An MCP tool that already started may have caused an arbitrary external
    // write and must not be repeated by the next provider.
    if (hasCommittedExternalToolEffect()) {
      return {
        responded: true,
        provider,
        modelId: providerInfo.model,
        usedFallbackText: false,
        fullText: "",
        toolStats: collectToolStats(),
      }
    }
    return null
  } finally {
    clearTimeout(attemptTimeoutId)
  }
}

async function createAgentModel(props: {
  conversationId: string
  providerInfo: AIAgentModelConfig
  workspaceId: string
}) {
  const { conversationId, providerInfo, workspaceId } = props

  if (isOpenaiCompatibleProviderModel(providerInfo)) {
    const integration =
      await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
        workspaceId,
        id: providerInfo.integrationId,
      })

    if (!integration?.enabled) {
      return null
    }

    return createOpenaiCompatibleModelInstance({
      integration,
      modelId: providerInfo.model,
    })
  }

  const integration = await aiIntegrationService.findBy({
    workspaceId,
    provider: providerInfo.provider,
  })

  if (!integration) {
    return null
  }

  return createAIModelInstance({
    model: integration,
    provider: providerInfo.provider,
    modelId: providerInfo.model,
    traceId: conversationId,
  })
}

function isNativeProviderModel(
  providerInfo: AIAgentModelConfig,
): providerInfo is AIAgentProviderModel {
  return "provider" in providerInfo
}

function isOpenaiCompatibleProviderModel(
  providerInfo: AIAgentModelConfig,
): providerInfo is AIAgentOpenaiCompatibleProviderModel {
  return "kind" in providerInfo && providerInfo.kind === "openaiCompatible"
}

function getProviderName(providerInfo: AIAgentModelConfig) {
  return isOpenaiCompatibleProviderModel(providerInfo)
    ? "openaiCompatible"
    : providerInfo.provider
}
