import { integrationZaloPersonalService } from "@inboxos.io/business"
import { distributedLock } from "@inboxos.io/redis"
import { enqueueZaloPersonalGroupReconcile } from "../../integration/handlers/zalo-personal-member-backfill"
import { logger } from "../../lib/logger"

const LOCK_KEY = "schedule:reconcile-zalo-personal-groups"
const LOCK_TTL_SECONDS = 300

/**
 * Lượt quét định kỳ (6 giờ): xếp reconcile ưu tiên thấp cho mọi tài khoản Zalo
 * Personal đang kết nối. Bản thân job `low` chỉ chọn nhóm quá hạn 24 giờ hoặc
 * đang `needsReconcile`, và chịu ngân sách gọi Zalo theo tài khoản.
 */
export const reconcileZaloPersonalGroupsSweep = async () =>
  distributedLock.runExclusive({
    key: LOCK_KEY,
    timeoutInSeconds: LOCK_TTL_SECONDS,
    fn: async () => {
      const accounts =
        await integrationZaloPersonalService.listForSessionRestore()
      for (const account of accounts) {
        await enqueueZaloPersonalGroupReconcile({
          workspaceId: account.workspaceId,
          integrationId: account.id,
          reason: "sweep",
        })
      }
      if (accounts.length > 0) {
        logger.info(
          { accounts: accounts.length },
          "Queued Zalo Personal group reconcile sweep",
        )
      }
      return { queued: accounts.length }
    },
  })
