import { type DatabaseClient, db } from "@inboxos.io/database/client"
import type { AIAgentProvider } from "@inboxos.io/database/partials"
import { workspaceAiModelRepository } from "@inboxos.io/database/repositories"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"
import { AuthType, authValueSchema } from "@inboxos.io/sdk"
import { readProviderApiKey } from "../ai-model-catalog/service"
import { notFoundException, validationException } from "../errors"
import { integrationOpenaiCompatibleService } from "../integration-openai-compatible"
import { probeWorkspaceAiModel } from "./probe"
import type {
  DeleteWorkspaceAiModelParams,
  ImportWorkspaceAiModelsParams,
  ListWorkspaceAiModelsParams,
  RemoveWorkspaceAiModelsByProviderParams,
  TestWorkspaceAiModelParams,
  ToggleWorkspaceAiModelParams,
  UpsertCustomWorkspaceAiModelParams,
  WorkspaceAiModelTestResult,
} from "./types"

function normalizeIntegrationId(
  provider: string,
  integrationId?: string | null,
): string | null {
  if (provider === "openaiCompatible") {
    return integrationId?.trim() || null
  }
  return null
}

/**
 * Dịch vụ quản lý danh mục model AI đã lưu trữ cho từng workspace.
 */
class WorkspaceAiModelService {
  async list(
    params: ListWorkspaceAiModelsParams,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel[]> {
    return await workspaceAiModelRepository.listByWorkspace(
      {
        workspaceId: params.workspaceId,
        provider: params.provider,
        integrationId: params.integrationId,
        enabledOnly: params.enabledOnly,
      },
      tx,
    )
  }

  async importModels(
    params: ImportWorkspaceAiModelsParams,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel[]> {
    const normalizedIntegrationId = normalizeIntegrationId(
      params.provider,
      params.integrationId,
    )
    if (params.provider === "openaiCompatible" && !normalizedIntegrationId) {
      throw validationException(
        "integrationId",
        "An OpenAI-compatible integrationId is required.",
      )
    }

    const deduped = new Map<
      string,
      {
        modelId: string
        label: string
        capabilities?: ImportWorkspaceAiModelsParams["models"][number]["capabilities"]
      }
    >()
    for (const model of params.models) {
      const modelId = model.modelId.trim()
      if (!modelId) {
        continue
      }
      deduped.set(modelId, {
        modelId,
        label: model.label?.trim() || modelId,
        capabilities: model.capabilities,
      })
    }

    return await workspaceAiModelRepository.upsertImportedBatch(
      {
        workspaceId: params.workspaceId,
        provider: params.provider,
        integrationId: normalizedIntegrationId,
        models: [...deduped.values()],
      },
      tx,
    )
  }

  async upsertCustomModel(
    params: UpsertCustomWorkspaceAiModelParams,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel> {
    const normalizedIntegrationId = normalizeIntegrationId(
      params.provider,
      params.integrationId,
    )
    if (params.provider === "openaiCompatible" && !normalizedIntegrationId) {
      throw validationException(
        "integrationId",
        "An OpenAI-compatible integrationId is required.",
      )
    }
    const modelId = params.modelId.trim()
    if (!modelId) {
      throw validationException("modelId", "Model ID is required.")
    }
    const label = params.label.trim() || modelId

    return await workspaceAiModelRepository.upsertCustom(
      {
        workspaceId: params.workspaceId,
        provider: params.provider,
        integrationId: normalizedIntegrationId,
        modelId,
        label,
        capabilities: params.capabilities ?? {},
        enabled: params.enabled,
      },
      tx,
    )
  }

  async toggleModel(
    params: ToggleWorkspaceAiModelParams,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel> {
    const updated = await workspaceAiModelRepository.setEnabled(
      {
        workspaceId: params.workspaceId,
        id: params.id,
        enabled: params.enabled,
      },
      tx,
    )
    if (!updated) {
      throw notFoundException("AI model not found.")
    }
    return updated
  }

  async deleteModel(
    params: DeleteWorkspaceAiModelParams,
    tx: DatabaseClient = db,
  ): Promise<{ deleted: true; id: string }> {
    const removed = await workspaceAiModelRepository.remove(
      {
        workspaceId: params.workspaceId,
        id: params.id,
      },
      tx,
    )
    if (!removed) {
      throw notFoundException("AI model not found.")
    }
    return { deleted: true, id: params.id }
  }

  async testModel(
    params: TestWorkspaceAiModelParams,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelTestResult> {
    const model = await workspaceAiModelRepository.findById(
      {
        workspaceId: params.workspaceId,
        id: params.id,
      },
      tx,
    )
    if (!model) {
      throw notFoundException("AI model not found.")
    }

    let apiKey: string | null = null
    let baseURL: string | undefined

    if (model.provider === "openaiCompatible") {
      if (!model.integrationId) {
        return {
          status: "unsupported",
          id: model.id,
          modelId: model.modelId,
          provider: model.provider,
          latencyMs: 0,
          message: "Missing OpenAI-compatible integrationId.",
        }
      }
      const integration =
        await integrationOpenaiCompatibleService.findByWorkspaceIdAndId({
          workspaceId: params.workspaceId,
          id: model.integrationId,
        })
      if (!integration) {
        return {
          status: "invalidKey",
          id: model.id,
          modelId: model.modelId,
          provider: model.provider,
          latencyMs: 0,
          message: "Connection not found.",
        }
      }
      const parsedAuth = authValueSchema.safeParse(integration.auth)
      if (
        parsedAuth.success &&
        parsedAuth.data.authType === AuthType.secretText
      ) {
        apiKey = parsedAuth.data.secretText
      } else {
        apiKey = ""
      }
      baseURL = integration.baseURL
    } else {
      apiKey = await readProviderApiKey(
        params.workspaceId,
        model.provider as AIAgentProvider,
      )
      if (!apiKey) {
        return {
          status: "invalidKey",
          id: model.id,
          modelId: model.modelId,
          provider: model.provider,
          latencyMs: 0,
          message: "Provider is not connected.",
        }
      }
    }

    const role = model.capabilities?.role
    const isEmbedding = role === "embedding"
    const isClassify = role === "classify"
    const outcome = await probeWorkspaceAiModel({
      provider: model.provider,
      modelId: model.modelId,
      apiKey,
      baseURL,
      isEmbedding,
      isClassify,
    })

    return {
      status: outcome.status,
      id: model.id,
      modelId: model.modelId,
      provider: model.provider,
      latencyMs: outcome.latencyMs,
      dimensions: outcome.dimensions,
      message: outcome.message,
    }
  }

  async removeByProvider(
    params: RemoveWorkspaceAiModelsByProviderParams,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const normalizedIntegrationId = normalizeIntegrationId(
      params.provider,
      params.integrationId,
    )
    return await workspaceAiModelRepository.removeByProvider(
      {
        workspaceId: params.workspaceId,
        provider: params.provider,
        integrationId: normalizedIntegrationId,
      },
      tx,
    )
  }
}

export const workspaceAiModelService = new WorkspaceAiModelService()
export { WorkspaceAiModelService }
