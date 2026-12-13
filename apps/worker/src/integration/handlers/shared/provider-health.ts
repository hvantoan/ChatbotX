import { aiProviderHealthService } from "@inboxos.io/business"
import { providerHealthKeyFromModel } from "@inboxos.io/business/ai-provider-health/rules"
import type {
  AIAgentModelConfig,
  AIAgentProviderModels,
} from "@inboxos.io/database/partials"
import { logger } from "../../../lib/logger"

type HealthService = typeof aiProviderHealthService

/**
 * Barrel `@inboxos.io/business` bị nhiều suite của worker mock bằng factory chỉ
 * khai báo vài service, nên service này có thể vắng mặt lúc chạy test. Đọc một
 * export không tồn tại trên mock còn ném lỗi ngay tại chỗ truy cập, nên phải
 * bọc lại: thiếu service sức khỏe chỉ mất phần tối ưu, không được làm hỏng cả
 * chuỗi trả lời.
 */
function healthService(): HealthService | null {
  try {
    const service = aiProviderHealthService as HealthService | undefined
    return service ?? null
  } catch {
    return null
  }
}

/** Khóa sức khỏe của một entry model (OpenAI-compatible tách theo kết nối). */
export function providerHealthKeyOf(providerInfo: AIAgentModelConfig): string {
  return providerHealthKeyFromModel(providerInfo)
}

/**
 * CB-79: bỏ khỏi chuỗi những provider đang bị loại vì hỏng (khóa sai hoặc ba
 * lỗi liên tiếp trong 15 phút). Chuỗi không bao giờ rỗng — nếu tất cả đều bị
 * loại thì vẫn thử provider đầu tiên.
 */
export async function excludeUnhealthyProviders(input: {
  workspaceId: string
  providers: AIAgentProviderModels
}): Promise<AIAgentProviderModels> {
  const service = healthService()
  if (!service) {
    return input.providers
  }
  return await service.filterUsable(input)
}

/** Kết quả một provider sau khi hết ngân sách thử lại của CB-77. */
export type ProviderHealthOutcome =
  | { status: "success" }
  | { status: "failed"; reason: string }

/**
 * Ghi nhận kết quả gọi thật vào trạng thái sức khỏe. Chỉ ghi khi provider thực
 * sự thắng hoặc thua; chuỗi bị dừng vì side effect/tạm dừng không phán xét gì
 * về provider.
 */
export async function recordProviderHealth(input: {
  workspaceId: string
  providerKey: string
  provider: string
  outcome: ProviderHealthOutcome
}): Promise<void> {
  const service = healthService()
  if (!service) {
    return
  }
  try {
    if (input.outcome.status === "success") {
      await service.recordSuccess({
        workspaceId: input.workspaceId,
        providerKey: input.providerKey,
      })
      return
    }
    await service.recordFailure({
      workspaceId: input.workspaceId,
      providerKey: input.providerKey,
      reason: input.outcome.reason,
    })
  } catch (error) {
    logger.warn(
      {
        err: error,
        workspaceId: input.workspaceId,
        provider: input.provider,
      },
      "[provider-health] recording a provider outcome failed",
    )
  }
}
