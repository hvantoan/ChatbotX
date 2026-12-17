import {
  integrationZaloPersonalService,
  withBlockedOwnerGuard,
  type ZaloPersonalGroupEventInput,
  zaloPersonalGroupService,
} from "@inboxos.io/business"
import {
  type ZaloPersonalGroupEventPayload,
  zaloPersonalGroupEventPayloadSchema,
} from "@inboxos.io/integration-zalo-personal"
import type { IntegrationJobZaloPersonalGroupEvent } from "@inboxos.io/worker-config"
import { logger } from "../../lib/logger"
import { enqueueZaloPersonalGroupReconcile } from "./zalo-personal-member-backfill"

/**
 * `time` của zca-js là chuỗi milisecond; gateway đã đổi sang number. Thiếu thì
 * dùng giờ nhận, chấp nhận rằng sự kiện đó không còn chặn được snapshot cũ.
 */
function resolveEventTime(time: number): Date {
  const now = Date.now()
  return Number.isFinite(time) && time > 0
    ? new Date(Math.min(time, now))
    : new Date(now)
}

function toEventInput(
  payload: ZaloPersonalGroupEventPayload,
): ZaloPersonalGroupEventInput | null {
  if (!payload.groupId) {
    return null
  }
  return {
    type: payload.type,
    groupId: payload.groupId,
    ...(payload.groupName ? { groupName: payload.groupName } : {}),
    ...(payload.avatar ? { avatar: payload.avatar } : {}),
    ...(payload.creatorId ? { creatorId: payload.creatorId } : {}),
    updateMembers: payload.updateMembers,
    time: resolveEventTime(payload.time),
  }
}

export async function handleZaloPersonalGroupEvent(
  data: IntegrationJobZaloPersonalGroupEvent["data"],
): Promise<void> {
  const parsed = zaloPersonalGroupEventPayloadSchema.safeParse(data.payload)
  if (!parsed.success) {
    logger.warn(
      { err: parsed.error, integrationIdentifier: data.integrationIdentifier },
      "Dropped a malformed Zalo Personal group event",
    )
    return
  }
  const payload = parsed.data
  const row = await integrationZaloPersonalService.findByZaloUid(
    data.integrationIdentifier,
  )
  if (!row) {
    logger.warn(
      { integrationIdentifier: data.integrationIdentifier },
      "Dropped a Zalo Personal group event for an unknown account",
    )
    return
  }
  /**
   * `integrationId` trong payload do gateway điền, nhưng nguồn tin cậy là tài
   * khoản đã ký request: sự kiện nhắm tài khoản khác thì bỏ, không ghi chéo.
   */
  if (payload.integrationId !== row.id) {
    logger.warn(
      { integrationIdentifier: data.integrationIdentifier },
      "Dropped a Zalo Personal group event addressed to another integration",
    )
    return
  }

  await withBlockedOwnerGuard(row.workspaceId, async () => {
    if (payload.type === "reconnect") {
      await enqueueZaloPersonalGroupReconcile({
        workspaceId: row.workspaceId,
        integrationId: row.id,
        reason: "reconnect",
      })
      return
    }
    const event = toEventInput(payload)
    if (!event) {
      logger.warn(
        { integrationIdentifier: data.integrationIdentifier },
        "Dropped a Zalo Personal group event without a group id",
      )
      return
    }
    const result = await zaloPersonalGroupService.applyGroupEvent({
      workspaceId: row.workspaceId,
      inboxId: row.inboxId,
      accountUid: row.zaloUid,
      event,
    })
    logger.info(
      {
        workspaceId: row.workspaceId,
        integrationId: row.id,
        groupId: event.groupId,
        eventType: event.type,
        status: result.status,
        ...(result.reason ? { reason: result.reason } : {}),
      },
      "Applied Zalo Personal group event",
    )
    /**
     * Kể cả khi sự kiện bị bỏ (cũ hơn mốc đã lưu, hoặc roster từng phần không
     * có dòng của người rời), dữ liệu có thể đã lệch: xếp reconcile thay vì
     * lặng lẽ bỏ qua.
     */
    if (result.needsReconcile) {
      await enqueueZaloPersonalGroupReconcile({
        workspaceId: row.workspaceId,
        integrationId: row.id,
        reason: "needs_reconcile",
        groupIds: [event.groupId],
      })
    }
  })
}
