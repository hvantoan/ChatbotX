import {
  aiProviderHealthService,
  hasWorkspacePermission,
  normalizeMasterAgentPermissions,
} from "@inboxos.io/business"
import {
  AiModelCatalogError,
  aiModelCatalogService,
} from "@inboxos.io/business/ai-model-catalog"
import {
  InboxOSException,
  validationException,
} from "@inboxos.io/business/errors"
import type {
  AIAgentProvider,
  WorkspaceAiModelCapabilities,
} from "@inboxos.io/database/partials"
import { notFound } from "next/navigation"
import {
  type CurrentUserAndTargetWorkspace,
  getCurrentUserAndTargetWorkspace,
} from "@/lib/auth/utils"

/**
 * Managing a workspace's AI defaults is administrative: it steers every AI
 * feature. The Master Agent's manage level owns it, and a member holding the
 * automation (`flows`) permission keeps the same power they already had over
 * AI agents.
 */
export function requireAiProvidersManageAccess(permissions: unknown): void {
  const input = permissions as {
    superAdmin?: boolean
    masterAgentManage?: boolean
    flows?: boolean
  }
  if (
    normalizeMasterAgentPermissions(input).manage ||
    hasWorkspacePermission(input as Record<string, unknown>, "flows")
  ) {
    return
  }
  throw new InboxOSException(
    "You need the masterAgentManage permission to manage AI providers and defaults.",
    "masterAgentForbidden",
    403,
  )
}

/** The HTTP status each catalog failure maps to, in one place. */
const CATALOG_ERROR_STATUS: Record<string, number> = {
  notConnected: 400,
  unauthorized: 400,
  unsupported: 400,
  ssrfBlocked: 400,
  unreachable: 502,
}

/**
 * The one implementation behind both the public and the private model-listing
 * operation: validates the selector, asks the catalog service, and maps its
 * typed failures onto API errors. Upstream bodies never reach the caller — the
 * messages here are the whole contract.
 */
export async function listModelsForCaller(input: {
  workspaceId: string
  provider?: string
  integrationId?: string
}): Promise<{
  models: {
    id: string
    label?: string
    capabilities?: WorkspaceAiModelCapabilities
  }[]
  manualAllowed: true
}> {
  if (Boolean(input.provider) === Boolean(input.integrationId)) {
    throw validationException(
      "provider",
      "Provide exactly one of provider or integrationId.",
    )
  }
  try {
    return await aiModelCatalogService.listModels(
      input.provider
        ? { workspaceId: input.workspaceId, provider: input.provider }
        : {
            workspaceId: input.workspaceId,
            openaiCompatibleIntegrationId: input.integrationId as string,
          },
    )
  } catch (error) {
    if (error instanceof AiModelCatalogError) {
      throw new InboxOSException(
        error.message,
        error.code,
        CATALOG_ERROR_STATUS[error.code] ?? 400,
      )
    }
    throw error
  }
}

/**
 * Dùng chung cho API công khai và hành động trong Settings → AI Providers
 * (CB-79). Kết quả kiểm tra là dữ liệu, không phải lỗi HTTP: `invalidKey` và
 * `unreachable` đều đã được ghi vào trạng thái sức khỏe nên caller chỉ cần đọc
 * `status`; chỉ sai tham số mới ném lỗi.
 */
export async function testProviderConnectionForCaller(input: {
  workspaceId: string
  provider?: string
  integrationId?: string
}) {
  if (Boolean(input.provider) === Boolean(input.integrationId)) {
    throw validationException(
      "provider",
      "Provide exactly one of provider or integrationId.",
    )
  }
  return await aiProviderHealthService.testConnection({
    workspaceId: input.workspaceId,
    provider: input.provider as AIAgentProvider | undefined,
    integrationId: input.integrationId,
  })
}

/**
 * Page gate for Settings → AI Providers: 404 (not 403) for a member without
 * the manage level or the automation permission, so the tab's existence is not
 * leaked to people who cannot use it.
 */
export async function requireAiProvidersPageAccess(
  workspaceId: string,
): Promise<CurrentUserAndTargetWorkspace> {
  const access = await getCurrentUserAndTargetWorkspace(workspaceId)
  if (!access) {
    notFound()
  }
  try {
    requireAiProvidersManageAccess(access.targetWorkspaceMember.permissions)
  } catch {
    notFound()
  }
  return access
}
