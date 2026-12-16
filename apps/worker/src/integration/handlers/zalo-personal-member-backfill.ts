import {
  integrationZaloPersonalService,
  zaloPersonalGroupService,
} from "@inboxos.io/business"
import {
  gatewayClient,
  ZaloPersonalAPIException,
} from "@inboxos.io/integration-zalo-personal"
import {
  LOW_BULK_PRIORITY,
  LowJobAction,
  lowQueue,
} from "@inboxos.io/worker-config"
import { logger } from "../../lib/logger"

const RETRY_DEFAULT_SECONDS = 60
const RETRY_MAX_SECONDS = 300
const SNAPSHOT_STALE_AFTER_MS = 24 * 60 * 60 * 1000

function retryDelaySeconds(err: ZaloPersonalAPIException): number {
  const retryAfter = err.retryAfterSeconds
  if (
    typeof retryAfter === "number" &&
    Number.isFinite(retryAfter) &&
    retryAfter > 0
  ) {
    return Math.min(RETRY_MAX_SECONDS, Math.ceil(retryAfter))
  }
  if (err.refreshCooldownUntil) {
    const retryAt = Date.parse(err.refreshCooldownUntil)
    if (!Number.isNaN(retryAt)) {
      const seconds = Math.ceil((retryAt - Date.now()) / 1000)
      if (seconds > 0) {
        return Math.min(RETRY_MAX_SECONDS, seconds)
      }
    }
  }
  return RETRY_DEFAULT_SECONDS
}

async function scheduleRetry(input: {
  workspaceId: string
  integrationId: string
  groupId: string
  delaySeconds: number
}): Promise<void> {
  try {
    await lowQueue.add(
      LowJobAction.zaloPersonalMemberBackfill,
      {
        type: LowJobAction.zaloPersonalMemberBackfill,
        data: {
          workspaceId: input.workspaceId,
          integrationId: input.integrationId,
        },
      },
      {
        priority: LOW_BULK_PRIORITY,
        delay: input.delaySeconds * 1000,
      },
    )
  } catch (err) {
    logger.error(
      {
        err,
        workspaceId: input.workspaceId,
        integrationId: input.integrationId,
        groupId: input.groupId,
      },
      "Failed to schedule Zalo group member backfill retry",
    )
  }
}

export async function backfillZaloPersonalGroupMembers(input: {
  workspaceId: string
  integrationId: string
}): Promise<void> {
  const row = await integrationZaloPersonalService.findById({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return
  }
  const groups = await zaloPersonalGroupService.listSyncedGroups({
    workspaceId: input.workspaceId,
    inboxId: row.inboxId,
  })
  const staleBefore = Date.now() - SNAPSHOT_STALE_AFTER_MS
  const pendingGroups = groups.filter((group) => {
    if (group.membershipStatus !== "active") {
      return false
    }
    if (group.syncedAt == null) {
      return true
    }
    return new Date(group.syncedAt).getTime() < staleBefore
  })
  for (const group of pendingGroups) {
    const snapshotStartedAt = new Date()
    try {
      const snapshot = await gatewayClient.getGroupMembers(
        row.zaloUid,
        group.groupId,
        { priority: "background" },
      )
      await zaloPersonalGroupService.applyGroupSnapshot({
        workspaceId: input.workspaceId,
        inboxId: row.inboxId,
        snapshot,
        snapshotStartedAt,
      })
    } catch (err) {
      if (err instanceof ZaloPersonalAPIException) {
        if (err.httpStatusCode === 404) {
          await zaloPersonalGroupService.markGroupNotFound({
            workspaceId: input.workspaceId,
            inboxId: row.inboxId,
            groupId: group.groupId,
          })
          continue
        }
        if (err.httpStatusCode === 409 || err.httpStatusCode === 429) {
          logger.warn(
            {
              err,
              workspaceId: input.workspaceId,
              integrationId: input.integrationId,
              groupId: group.groupId,
            },
            "Zalo group member backfill paused before finishing",
          )
          await scheduleRetry({
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: group.groupId,
            delaySeconds: retryDelaySeconds(err),
          })
          return
        }
        if (err.httpStatusCode >= 500) {
          logger.warn(
            {
              err,
              workspaceId: input.workspaceId,
              integrationId: input.integrationId,
              groupId: group.groupId,
            },
            "Zalo group member backfill paused after upstream error",
          )
          await scheduleRetry({
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: group.groupId,
            delaySeconds: retryDelaySeconds(err),
          })
          return
        }
      }
      logger.warn(
        {
          err,
          workspaceId: input.workspaceId,
          integrationId: input.integrationId,
          groupId: group.groupId,
        },
        "Zalo group member backfill skipped a group",
      )
    }
  }
}
