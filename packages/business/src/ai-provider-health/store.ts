import { distributedStore } from "@inboxos.io/redis"
import { logger } from "../logger"
import { type AiProviderHealthRecord, providerHealthKey } from "./rules"

/**
 * Tầng Redis thuần của sức khỏe provider (CB-79). Tách khỏi `service.ts` để
 * luồng lưu kết nối (`integration-ai-provider/connect`, dịch vụ
 * OpenAI-compatible) xóa được trạng thái hỏng mà không kéo theo
 * `ai-model-catalog` — nếu không sẽ thành vòng import giữa hai module.
 *
 * Mọi thao tác ở đây là best-effort: Redis hỏng không được làm hỏng việc lưu
 * kết nối hay một câu trả lời của bot.
 */

export async function readProviderHealthRecords(
  workspaceId: string,
  providerKeys: string[],
): Promise<Record<string, AiProviderHealthRecord | null>> {
  if (providerKeys.length === 0) {
    return {}
  }
  try {
    const redisKeys = providerKeys.map((key) =>
      providerHealthKey(workspaceId, key),
    )
    const stored =
      await distributedStore.getAll<AiProviderHealthRecord>(redisKeys)
    return providerKeys.reduce<Record<string, AiProviderHealthRecord | null>>(
      (records, providerKey, index) => {
        records[providerKey] = stored[redisKeys[index]] ?? null
        return records
      },
      {},
    )
  } catch (error) {
    logger.warn(
      { err: error, workspaceId },
      "AI provider health read failed, treating every provider as healthy",
    )
    return {}
  }
}

export async function writeProviderHealthRecord(input: {
  workspaceId: string
  providerKey: string
  record: AiProviderHealthRecord
  ttlSeconds?: number
}): Promise<void> {
  try {
    await distributedStore.put(
      providerHealthKey(input.workspaceId, input.providerKey),
      input.record,
      input.ttlSeconds,
    )
  } catch (error) {
    logger.warn(
      {
        err: error,
        workspaceId: input.workspaceId,
        provider: input.providerKey,
      },
      "AI provider health write failed",
    )
  }
}

/** Xóa trạng thái hỏng: gọi thành công, lưu kết nối, hoặc test thành công. */
export async function clearProviderHealth(input: {
  workspaceId: string
  providerKey: string
}): Promise<void> {
  try {
    await distributedStore.delete(
      providerHealthKey(input.workspaceId, input.providerKey),
    )
  } catch (error) {
    logger.warn(
      {
        err: error,
        workspaceId: input.workspaceId,
        provider: input.providerKey,
      },
      "AI provider health clear failed",
    )
  }
}
