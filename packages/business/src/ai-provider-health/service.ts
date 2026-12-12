import { db } from "@inboxos.io/database/client"
import {
  type AIAgentProvider,
  type AIAgentProviderModels,
  aiAgentProviders,
} from "@inboxos.io/database/partials"
import { AiModelCatalogError, aiModelCatalogService } from "../ai-model-catalog"
import { readProviderApiKey } from "../ai-model-catalog/service"
import { verifyAiProviderApiKey } from "../integration-ai-provider/verify"
import { logger } from "../logger"
import {
  type AiProviderHealthState,
  isProviderHealthRecordExcluded,
  nextProviderHealthRecord,
  openaiCompatibleHealthKey,
  pickUsableProviders,
  providerHealthKeyFromModel,
  providerHealthRecordTtlSeconds,
  summarizeProviderHealth,
} from "./rules"
import {
  clearProviderHealth,
  readProviderHealthRecords,
  writeProviderHealthRecord,
} from "./store"

const OPENAI_COMPATIBLE = "openaiCompatible" as const

/** Một provider đang được cấu hình trong workspace, kèm sức khỏe hiện tại. */
export type AiProviderHealthEntry = {
  provider: AIAgentProvider | typeof OPENAI_COMPATIBLE
  integrationId?: string
  name?: string
  providerKey: string
  state: AiProviderHealthState
  usable: boolean
  reason?: string
  since?: string
}

export type AiProviderHealthOverview = {
  providers: AiProviderHealthEntry[]
  usableCount: number
  warning: boolean
}

export type AiProviderConnectionTestStatus =
  | "ok"
  | "invalidKey"
  | "unreachable"
  | "notConnected"

export type AiProviderConnectionTestResult = {
  status: AiProviderConnectionTestStatus
  provider: AIAgentProvider | typeof OPENAI_COMPATIBLE
  integrationId?: string
}

type ConfiguredProvider = {
  provider: AIAgentProvider | typeof OPENAI_COMPATIBLE
  integrationId?: string
  name?: string
  providerKey: string
}

/**
 * Sức khỏe provider theo workspace (CB-79): trạng thái chỉ suy ra từ kết quả
 * gọi thật, không job dò định kỳ. `filterUsable` là điểm chuỗi fallback hỏi
 * trước khi thử một provider; `testConnection` là hành động thủ công duy nhất
 * tự gửi request.
 */
class AiProviderHealthService {
  /** Trạng thái của mọi provider đã cấu hình, kèm cờ cảnh báo cho banner. */
  async getOverview(input: {
    workspaceId: string
  }): Promise<AiProviderHealthOverview> {
    const configured = await this.listConfiguredProviders(input.workspaceId)
    const records = await readProviderHealthRecords(
      input.workspaceId,
      configured.map((entry) => entry.providerKey),
    )
    const now = Date.now()

    const providers = configured.map((entry) => {
      const record = records[entry.providerKey]
      if (!record) {
        return {
          ...entry,
          state: "healthy" as const,
          usable: true,
        }
      }
      const usable = !isProviderHealthRecordExcluded(record, now)
      if (usable) {
        return {
          ...entry,
          state: "healthy" as const,
          usable: true,
        }
      }
      return {
        ...entry,
        state: record.kind,
        usable: false,
        reason: record.reason,
        since: new Date(record.since).toISOString(),
      }
    })

    const summary = summarizeProviderHealth(providers.map((p) => p.usable))
    return {
      providers,
      usableCount: summary.usableCount,
      warning: summary.warning,
    }
  }

  /**
   * Bỏ provider đang bị loại khỏi chuỗi fallback. Redis lỗi thì trả nguyên danh
   * sách: bỏ sót một lần loại rẻ hơn nhiều so với làm hỏng câu trả lời.
   */
  async filterUsable(input: {
    workspaceId: string
    providers: AIAgentProviderModels
  }): Promise<AIAgentProviderModels> {
    if (input.providers.length === 0) {
      return input.providers
    }
    try {
      const records = await readProviderHealthRecords(
        input.workspaceId,
        input.providers.map((entry) => providerHealthKeyFromModel(entry)),
      )
      return pickUsableProviders(input.providers, records, Date.now())
    } catch (error) {
      logger.warn(
        { err: error, workspaceId: input.workspaceId },
        "AI provider health read failed, keeping the full fallback chain",
      )
      return input.providers
    }
  }

  /** Một lần gọi thành công xóa ngay trạng thái hỏng của provider đó. */
  async recordSuccess(input: {
    workspaceId: string
    providerKey: string
  }): Promise<void> {
    await clearProviderHealth(input)
  }

  /** Ghi nhận một lần gọi thất bại; lỗi không liên quan provider thì bỏ qua. */
  async recordFailure(input: {
    workspaceId: string
    providerKey: string
    reason: string
  }): Promise<void> {
    try {
      const records = await readProviderHealthRecords(input.workspaceId, [
        input.providerKey,
      ])
      const now = Date.now()
      const next = nextProviderHealthRecord(
        records[input.providerKey],
        input.reason,
        now,
      )
      if (!next) {
        return
      }
      await writeProviderHealthRecord({
        workspaceId: input.workspaceId,
        providerKey: input.providerKey,
        record: next,
        ttlSeconds: providerHealthRecordTtlSeconds(next),
      })
      logger.warn(
        {
          workspaceId: input.workspaceId,
          provider: input.providerKey,
          kind: next.kind,
          reason: next.reason,
          failures: next.failures,
          excluded: isProviderHealthRecordExcluded(next, now),
        },
        "AI provider health updated after a failed call",
      )
    } catch (error) {
      logger.warn(
        {
          err: error,
          workspaceId: input.workspaceId,
          provider: input.providerKey,
        },
        "AI provider health update failed",
      )
    }
  }

  /** Xóa trạng thái hỏng: gọi thành công, lưu kết nối, hoặc test thành công. */
  async clear(input: {
    workspaceId: string
    providerKey: string
  }): Promise<void> {
    await clearProviderHealth(input)
  }

  /**
   * Gửi một yêu cầu rẻ nhất tới provider (liệt kê model, timeout ngắn) rồi ghi
   * đè trạng thái suy ra bằng kết quả thật.
   */
  async testConnection(input: {
    workspaceId: string
    provider?: AIAgentProvider
    integrationId?: string
  }): Promise<AiProviderConnectionTestResult> {
    if (input.provider) {
      return await this.testNativeProvider(input.workspaceId, input.provider)
    }
    if (!input.integrationId) {
      throw new AiModelCatalogError(
        "notConnected",
        "Provide exactly one of provider or integrationId.",
      )
    }
    return await this.testOpenaiCompatible(
      input.workspaceId,
      input.integrationId,
    )
  }

  private async testNativeProvider(
    workspaceId: string,
    provider: AIAgentProvider,
  ): Promise<AiProviderConnectionTestResult> {
    const apiKey = await readProviderApiKey(workspaceId, provider)
    if (!apiKey) {
      return { status: "notConnected", provider }
    }
    const verdict = await verifyAiProviderApiKey(provider, apiKey)
    if (verdict === "valid") {
      await this.clear({ workspaceId, providerKey: provider })
      return { status: "ok", provider }
    }
    if (verdict === "invalid") {
      await this.recordFailure({
        workspaceId,
        providerKey: provider,
        reason: "invalid_api_key",
      })
      return { status: "invalidKey", provider }
    }
    await this.recordFailure({
      workspaceId,
      providerKey: provider,
      reason: "transport_timeout",
    })
    return { status: "unreachable", provider }
  }

  private async testOpenaiCompatible(
    workspaceId: string,
    integrationId: string,
  ): Promise<AiProviderConnectionTestResult> {
    const providerKey = openaiCompatibleHealthKey(integrationId)
    try {
      await aiModelCatalogService.listModels(
        { workspaceId, openaiCompatibleIntegrationId: integrationId },
        { skipCache: true },
      )
      await this.clear({ workspaceId, providerKey })
      return { status: "ok", provider: OPENAI_COMPATIBLE, integrationId }
    } catch (error) {
      if (!(error instanceof AiModelCatalogError)) {
        throw error
      }
      if (error.code === "notConnected") {
        return {
          status: "notConnected",
          provider: OPENAI_COMPATIBLE,
          integrationId,
        }
      }
      if (error.code === "unauthorized") {
        await this.recordFailure({
          workspaceId,
          providerKey,
          reason: "invalid_api_key",
        })
        return {
          status: "invalidKey",
          provider: OPENAI_COMPATIBLE,
          integrationId,
        }
      }
      if (error.code === "unreachable") {
        await this.recordFailure({
          workspaceId,
          providerKey,
          reason: "transport_timeout",
        })
      }
      return {
        status: "unreachable",
        provider: OPENAI_COMPATIBLE,
        integrationId,
      }
    }
  }

  private async listConfiguredProviders(
    workspaceId: string,
  ): Promise<ConfiguredProvider[]> {
    const [nativeRows, compatibleRows] = await Promise.all([
      db.query.integrationModel.findMany({
        where: {
          workspaceId,
          integrationType: { in: [...aiAgentProviders.options] },
        },
        columns: { integrationType: true },
      }),
      db.query.integrationOpenaiCompatibleModel.findMany({
        where: { workspaceId, enabled: true },
        columns: { id: true, name: true },
      }),
    ])

    const seen = new Set<string>()
    const native = nativeRows.flatMap((row) => {
      const provider = row.integrationType as AIAgentProvider
      if (!aiAgentProviders.safeParse(provider).success || seen.has(provider)) {
        return []
      }
      seen.add(provider)
      return [{ provider, providerKey: provider }]
    })
    const compatible = compatibleRows.map((row) => ({
      provider: OPENAI_COMPATIBLE,
      integrationId: row.id,
      name: row.name,
      providerKey: openaiCompatibleHealthKey(row.id),
    }))

    return [...native, ...compatible]
  }
}

export const aiProviderHealthService = new AiProviderHealthService()
export { AiProviderHealthService }
