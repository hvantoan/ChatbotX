import type { WorkspaceAiModelCapabilities } from "@inboxos.io/database/partials"

/** One model row as the picker shows it. */
export type StoredAiModel = {
  id: string
  label?: string
  capabilities?: WorkspaceAiModelCapabilities
}

/**
 * Why a listing failed, as the API and the UI map it. Deliberately coarse: no
 * upstream response body ever leaves this module, because it can echo the
 * provider's error text (and the key's rotations hints) back to the client.
 */
export type AiModelCatalogErrorCode =
  | "notConnected"
  | "unauthorized"
  | "unreachable"
  | "ssrfBlocked"
  | "unsupported"

export class AiModelCatalogError extends Error {
  readonly code: AiModelCatalogErrorCode

  constructor(code: AiModelCatalogErrorCode, message: string) {
    super(message)
    this.name = "AiModelCatalogError"
    this.code = code
  }
}

export type ListModelsInput =
  | { workspaceId: string; provider: string }
  | { workspaceId: string; openaiCompatibleIntegrationId: string }

export type ListModelsResult = {
  models: StoredAiModel[]
  /** Always true: an unlisted model id stays typeable. */
  manualAllowed: true
}
