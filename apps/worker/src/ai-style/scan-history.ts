import { runInboxStyleHistoryScan } from "@inboxos.io/ai/style-learning"
import { withBlockedOwnerGuard } from "@inboxos.io/business"
import { distributedLock, isLockAcquisitionError } from "@inboxos.io/redis"
import type { HeavyJobAiStyleScanHistory } from "@inboxos.io/worker-config"
import { isBotMessageQuotaReached } from "../lib/is-bot-message-quota-reached"
import { logger } from "../lib/logger"

const SCAN_LOCK_TIMEOUT_SECONDS = 600

/**
 * Job quét lịch sử chat người thật theo `inboxId` trên `heavyQueue`.
 * Bắt buộc chạy dưới `withBlockedOwnerGuard` và lock độc quyền theo inbox.
 */
export async function handleAiStyleScanHistory(
  data: HeavyJobAiStyleScanHistory["data"],
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    if (await isBotMessageQuotaReached(data.workspaceId)) {
      logger.info(
        { workspaceId: data.workspaceId, inboxId: data.inboxId },
        "[ai-style] scan skipped: bot message quota reached",
      )
      return
    }

    const lockKey = `ai-style-scan:${data.workspaceId}:${data.inboxId}`
    try {
      await distributedLock.runExclusive({
        key: lockKey,
        timeoutInSeconds: SCAN_LOCK_TIMEOUT_SECONDS,
        retryTimeoutInSeconds: 1,
        fn: async () => {
          const result = await runInboxStyleHistoryScan({
            workspaceId: data.workspaceId,
            inboxId: data.inboxId,
            rangeDays: data.rangeDays,
            senderIds: data.senderIds,
            scanRunId: data.scanRunId,
            requestedByUserId: data.requestedByUserId ?? null,
          })
          logger.info(
            {
              workspaceId: data.workspaceId,
              inboxId: data.inboxId,
              profileId: result.profile.id,
              version: result.profile.version,
              scannedConversations: result.scannedConversations,
              scannedTurns: result.scannedTurns,
              embeddedCount: result.embeddedCount,
              insertedCount: result.insertedCount,
              overriddenCount: result.overriddenCount,
              embeddingUnavailable: result.embeddingUnavailable,
            },
            "[ai-style] history scan completed",
          )
        },
      })
    } catch (err) {
      if (isLockAcquisitionError(err, lockKey)) {
        logger.info(
          { workspaceId: data.workspaceId, inboxId: data.inboxId },
          "[ai-style] scan skipped: another scan holds the lock",
        )
        return
      }
      throw err
    }
  })
}
