import type {
  WorkspaceAiModelCapabilities,
  WorkspaceAiModelProvider,
} from "@inboxos.io/database/partials"
import type { WorkspaceAiModelModel } from "@inboxos.io/database/types"

export type WorkspaceAiModelDTO = WorkspaceAiModelModel

export type WorkspaceAiModelTestStatus =
  | "ok"
  | "invalidKey"
  | "modelNotFound"
  | "unreachable"
  | "unsupported"

export type WorkspaceAiModelTestResult = {
  status: WorkspaceAiModelTestStatus
  id: string
  modelId: string
  provider: WorkspaceAiModelProvider
  latencyMs: number
  dimensions?: number
  message?: string
}

export type ListWorkspaceAiModelsParams = {
  workspaceId: string
  provider?: WorkspaceAiModelProvider
  integrationId?: string | null
  enabledOnly?: boolean
}

export type ImportWorkspaceAiModelsParams = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
  models: Array<{
    modelId: string
    label?: string
    capabilities?: WorkspaceAiModelCapabilities
  }>
}

export type UpsertCustomWorkspaceAiModelParams = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
  modelId: string
  label: string
  capabilities?: WorkspaceAiModelCapabilities
  enabled?: boolean
}

export type ToggleWorkspaceAiModelParams = {
  workspaceId: string
  id: string
  enabled: boolean
}

export type DeleteWorkspaceAiModelParams = {
  workspaceId: string
  id: string
}

export type TestWorkspaceAiModelParams = {
  workspaceId: string
  id: string
}

export type RemoveWorkspaceAiModelsByProviderParams = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
}
