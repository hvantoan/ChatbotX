import {
  integrationZaloPersonalService,
  type ZaloPersonalGroupRow,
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

export type ZaloPersonalReconcileReason =
  | "reconnect"
  | "needs_reconcile"
  | "sweep"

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

/**
 * Đẩy một lượt đồng bộ roster chạy nền (ưu tiên thấp, ngân sách gọi Zalo dùng
 * chung theo tài khoản). Gateway gọi lại sau khi kết nối lại, và worker gọi khi
 * một nhóm bị đánh dấu `needsReconcile`.
 */
export async function enqueueZaloPersonalGroupReconcile(input: {
  workspaceId: string
  integrationId: string
  reason: ZaloPersonalReconcileReason
  groupIds?: string[]
  delaySeconds?: number
}): Promise<void> {
  try {
    await lowQueue.add(
      LowJobAction.zaloPersonalGroupReconcile,
      {
        type: LowJobAction.zaloPersonalGroupReconcile,
        data: {
          workspaceId: input.workspaceId,
          integrationId: input.integrationId,
          reason: input.reason,
          ...(input.groupIds && input.groupIds.length > 0
            ? { groupIds: input.groupIds }
            : {}),
        },
      },
      {
        priority: LOW_BULK_PRIORITY,
        ...(input.delaySeconds ? { delay: input.delaySeconds * 1000 } : {}),
      },
    )
  } catch (err) {
    logger.error(
      {
        err,
        workspaceId: input.workspaceId,
        integrationId: input.integrationId,
      },
      "Failed to enqueue Zalo group reconcile",
    )
  }
}

/**
 * Nhóm đáng đồng bộ lại. Nhóm đã rời/không tìm thấy không bao giờ reconcile tự
 * động; `needs_reconcile` chỉ lấy đúng cờ, `reconnect` lấy mọi nhóm đang hoạt
 * động (có thể đã bỏ lỡ sự kiện trong lúc mất kết nối), `sweep` lấy nhóm quá
 * hạn 24 giờ.
 */
export function selectZaloPersonalGroupsForReconcile(
  groups: ZaloPersonalGroupRow[],
  input: {
    reason: ZaloPersonalReconcileReason
    groupIds?: string[]
    staleBefore: number
  },
): ZaloPersonalGroupRow[] {
  const scoped = input.groupIds?.length ? new Set(input.groupIds) : undefined
  return groups.filter((group) => {
    if (group.membershipStatus !== "active") {
      return false
    }
    if (scoped && !scoped.has(group.groupId)) {
      return false
    }
    if (input.reason === "reconnect") {
      return true
    }
    if (input.reason === "needs_reconcile") {
      return group.needsReconcile
    }
    return (
      group.needsReconcile ||
      group.syncedAt == null ||
      new Date(group.syncedAt).getTime() < input.staleBefore
    )
  })
}

type SnapshotOutcome =
  | { status: "ok" }
  | { status: "skipped" }
  /** `retryAfterSeconds` chỉ có khi đáng hẹn lại (429/5xx), không phải khi phiên ngắt. */
  | { status: "paused"; retryAfterSeconds?: number }

/**
 * Snapshot một nhóm qua gateway (ưu tiên `background`, chịu ngân sách gọi
 * chung). `paused` = phải dừng cả lượt. Phiên ngắt (409) không hẹn lại: tín
 * hiệu reconnect hoặc lượt quét kế tiếp sẽ chạy, còn hẹn lại chỉ tạo vòng lặp
 * 60 giây cho một tài khoản đang offline.
 */
async function snapshotZaloPersonalGroup(input: {
  workspaceId: string
  integrationId: string
  zaloUid: string
  inboxId: string
  groupId: string
  retryBackfillOnPause: boolean
}): Promise<SnapshotOutcome> {
  const snapshotStartedAt = new Date()
  try {
    const snapshot = await gatewayClient.getGroupMembers(
      input.zaloUid,
      input.groupId,
      { priority: "background" },
    )
    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: input.workspaceId,
      inboxId: input.inboxId,
      snapshot,
      snapshotStartedAt,
    })
    return { status: "ok" }
  } catch (err) {
    if (err instanceof ZaloPersonalAPIException) {
      if (err.httpStatusCode === 404) {
        await zaloPersonalGroupService.markGroupNotFound({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          groupId: input.groupId,
          snapshotStartedAt,
        })
        return { status: "skipped" }
      }
      if (err.httpStatusCode === 409) {
        logger.warn(
          {
            err,
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: input.groupId,
          },
          "Zalo group member snapshot paused: session is not connected",
        )
        return { status: "paused" }
      }
      if (err.httpStatusCode === 429) {
        logger.warn(
          {
            err,
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: input.groupId,
          },
          "Zalo group member snapshot paused before finishing",
        )
        const delaySeconds = retryDelaySeconds(err)
        if (input.retryBackfillOnPause) {
          await scheduleRetry({
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: input.groupId,
            delaySeconds,
          })
        }
        return { status: "paused", retryAfterSeconds: delaySeconds }
      }
      if (err.httpStatusCode >= 500) {
        logger.warn(
          {
            err,
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: input.groupId,
          },
          "Zalo group member snapshot paused after upstream error",
        )
        const delaySeconds = retryDelaySeconds(err)
        if (input.retryBackfillOnPause) {
          await scheduleRetry({
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            groupId: input.groupId,
            delaySeconds,
          })
        }
        return { status: "paused", retryAfterSeconds: delaySeconds }
      }
    }
    logger.warn(
      {
        err,
        workspaceId: input.workspaceId,
        integrationId: input.integrationId,
        groupId: input.groupId,
      },
      "Zalo group member snapshot skipped a group",
    )
    return { status: "skipped" }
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
    const outcome = await snapshotZaloPersonalGroup({
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      zaloUid: row.zaloUid,
      inboxId: row.inboxId,
      groupId: group.groupId,
      retryBackfillOnPause: true,
    })
    if (outcome.status === "paused") {
      return
    }
  }
}

export async function reconcileZaloPersonalGroups(input: {
  workspaceId: string
  integrationId: string
  reason: ZaloPersonalReconcileReason
  groupIds?: string[]
}): Promise<{ snapshotted: number; paused: boolean }> {
  const row = await integrationZaloPersonalService.findById({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return { snapshotted: 0, paused: false }
  }
  const groups = await zaloPersonalGroupService.listSyncedGroups({
    workspaceId: input.workspaceId,
    inboxId: row.inboxId,
  })
  const candidates = selectZaloPersonalGroupsForReconcile(groups, {
    reason: input.reason,
    groupIds: input.groupIds,
    staleBefore: Date.now() - SNAPSHOT_STALE_AFTER_MS,
  })
  let snapshotted = 0
  for (let index = 0; index < candidates.length; index += 1) {
    const group = candidates[index]
    if (!group) {
      continue
    }
    const outcome = await snapshotZaloPersonalGroup({
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      zaloUid: row.zaloUid,
      inboxId: row.inboxId,
      groupId: group.groupId,
      retryBackfillOnPause: false,
    })
    if (outcome.status === "paused") {
      /**
       * Hẹn lại đúng phần còn lại của lượt: nhóm đã snapshot xong không bị gọi
       * lại, và lý do (reconnect/sweep) không bị mất. Chỉ hẹn lại khi có mốc
       * thử lại (429/5xx); phiên ngắt để tín hiệu reconnect hoặc lượt quét kế tiếp lo.
       */
      if (outcome.retryAfterSeconds) {
        await enqueueZaloPersonalGroupReconcile({
          workspaceId: input.workspaceId,
          integrationId: input.integrationId,
          reason: input.reason,
          groupIds: candidates
            .slice(index)
            .map((candidate) => candidate.groupId),
          delaySeconds: outcome.retryAfterSeconds,
        })
      }
      return { snapshotted, paused: true }
    }
    if (outcome.status === "ok") {
      snapshotted += 1
    }
  }
  if (snapshotted > 0) {
    logger.info(
      {
        workspaceId: input.workspaceId,
        integrationId: input.integrationId,
        reason: input.reason,
        snapshotted,
      },
      "Zalo group reconcile finished",
    )
  }
  return { snapshotted, paused: false }
}
