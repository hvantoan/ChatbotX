import { db } from "@inboxos.io/database/client"
import {
  type AIAgentProviderModels,
  aiAgentProviders,
} from "@inboxos.io/database/partials"
import { workspaceAiDefaultsModel } from "@inboxos.io/database/schema"
import { validationException } from "../errors"
import {
  type AiModelKind,
  resolveModelList,
  type WorkspaceAiDefaults,
} from "./resolve-models"

const EMPTY_DEFAULTS: WorkspaceAiDefaults = {
  classifyModels: [],
  llmModels: [],
}

/**
 * Workspace-level default models for the two roles every AI feature resolves
 * against (see `resolveModelList`). One row per workspace; a missing row means
 * "no defaults configured" and every consumer keeps its own list.
 */
class AiDefaultsService {
  async get(workspaceId: string): Promise<WorkspaceAiDefaults> {
    const row = await db.query.workspaceAiDefaultsModel.findFirst({
      where: { workspaceId },
    })
    if (!row) {
      return { ...EMPTY_DEFAULTS }
    }
    return {
      classifyModels: (row.classifyModels ?? []) as AIAgentProviderModels,
      llmModels: (row.llmModels ?? []) as AIAgentProviderModels,
    }
  }

  /**
   * Creates or replaces the workspace's defaults. Every entry is checked
   * against the workspace's own connections first: a default pointing at an
   * integration the workspace never connected (or disabled) would fail on
   * every classifier call until someone noticed.
   */
  async update(input: {
    workspaceId: string
    classifyModels?: AIAgentProviderModels
    llmModels?: AIAgentProviderModels
  }): Promise<WorkspaceAiDefaults> {
    const current = await this.get(input.workspaceId)
    const next: WorkspaceAiDefaults = {
      classifyModels: input.classifyModels ?? current.classifyModels,
      llmModels: input.llmModels ?? current.llmModels,
    }

    await this.assertModelsConnected(input.workspaceId, [
      ...next.classifyModels,
      ...next.llmModels,
    ])

    await db
      .insert(workspaceAiDefaultsModel)
      .values({
        workspaceId: input.workspaceId,
        classifyModels: next.classifyModels as never,
        llmModels: next.llmModels as never,
      })
      .onConflictDoUpdate({
        target: workspaceAiDefaultsModel.workspaceId,
        set: {
          classifyModels: next.classifyModels as never,
          llmModels: next.llmModels as never,
        },
      })

    return next
  }

  /** The single resolution entry point every consumer calls. */
  async resolveModels(input: {
    workspaceId: string
    kind: AiModelKind
    override?: AIAgentProviderModels | null
    fallback?: AIAgentProviderModels | null
  }): Promise<AIAgentProviderModels> {
    const defaults = await this.get(input.workspaceId)
    return resolveModelList({
      kind: input.kind,
      override: input.override,
      defaults,
      fallback: input.fallback,
    })
  }

  /**
   * A model entry names either a built-in provider or one OpenAI-compatible
   * integration. Connected = the workspace has the provider's `Integration`
   * row (the shared parent every AI provider table hangs off), so one query
   * checks a whole list.
   */
  private async assertModelsConnected(
    workspaceId: string,
    models: AIAgentProviderModels,
  ): Promise<void> {
    if (models.length === 0) {
      return
    }
    const connected = await db.query.integrationModel.findMany({
      where: {
        workspaceId,
        integrationType: {
          in: [...aiAgentProviders.options, "openaiCompatible"],
        },
      },
      columns: { integrationType: true },
    })
    const connectedTypes = new Set(connected.map((row) => row.integrationType))
    const missing = models.find(
      (entry) =>
        !connectedTypes.has(
          "provider" in entry ? entry.provider : "openaiCompatible",
        ),
    )
    if (missing) {
      const label =
        "provider" in missing ? missing.provider : "openai-compatible"
      throw validationException(
        "models",
        `The ${label} provider is not connected in this workspace.`,
      )
    }
  }
}

export const aiDefaultsService = new AiDefaultsService()
export { AiDefaultsService }
