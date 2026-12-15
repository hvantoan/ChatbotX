import {
  integrationZaloPersonalService,
  zaloPersonalGroupService,
} from "@inboxos.io/business"
import {
  gatewayClient,
  ZaloPersonalAPIException,
} from "@inboxos.io/integration-zalo-personal"
import { logger } from "../../lib/logger"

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
  for (const group of groups) {
    if (group.membershipStatus !== "active") {
      continue
    }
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
