import type { AIAgentProviderModels } from "@inboxos.io/database/partials"

/**
 * The two model roles a workspace configures: `classify` runs the cheap
 * structured calls (Master Agent router, handoff re-entry, comment moderation,
 * TikTok high-intent), `llm` generates text replies.
 */
export type AiModelKind = "classify" | "llm"

export type WorkspaceAiDefaults = {
  classifyModels: AIAgentProviderModels
  llmModels: AIAgentProviderModels
}

export type ResolveModelsInput = {
  kind: AiModelKind
  /** The consumer's own list (AI agent, Master Agent, flow step). */
  override?: AIAgentProviderModels | null
  /** The workspace defaults; omitted when the caller has none at hand. */
  defaults?: Partial<WorkspaceAiDefaults> | null
  /**
   * Last resort, used only when neither the override nor the workspace default
   * produced a model. Classifiers pass the owning AI agent's own `models` here,
   * which is exactly today's behavior when no workspace default is set.
   */
  fallback?: AIAgentProviderModels | null
}

/**
 * THE resolution rule, in one place: an override wins, then the workspace
 * default for that kind, then the caller's fallback. An empty array at any
 * level means "not configured" and falls through to the next one — never an
 * error, because "inherit" is the documented behavior of an empty list.
 */
export function resolveModelList(
  input: ResolveModelsInput,
): AIAgentProviderModels {
  const override = input.override ?? []
  if (override.length > 0) {
    return override
  }
  const workspaceDefault =
    (input.kind === "classify"
      ? input.defaults?.classifyModels
      : input.defaults?.llmModels) ?? []
  if (workspaceDefault.length > 0) {
    return workspaceDefault
  }
  return input.fallback ?? []
}
