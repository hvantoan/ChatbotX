import { randomBytes } from "node:crypto"
import {
  integrationZaloPersonalService,
  zaloPersonalGroupService,
} from "@inboxos.io/business"
import type { ZaloPersonalGroupReplyConfig } from "@inboxos.io/database/schema"
import {
  toContactSourceId,
  ZaloPersonalAPIException,
} from "@inboxos.io/integration-zalo-personal"
import {
  LOW_BULK_PRIORITY,
  LowJobAction,
  lowQueue,
} from "@inboxos.io/worker-config"
import { logger } from "@/lib/log"
import { zaloPersonalGateway } from "./gateway"

export async function connectZaloPersonalWithCredentials(input: {
  workspaceId: string
  name: string
  zaloUid?: string
  avatar?: string
  proxyUrl?: string | null
  groupReplyConfig?: ZaloPersonalGroupReplyConfig
  credentials: {
    imei: string
    cookie: unknown
    userAgent: string
  }
}) {
  const proxyUrl = input.proxyUrl || undefined
  let zaloUid = input.zaloUid
  let avatar = input.avatar

  if (!zaloUid) {
    const verified = await zaloPersonalGateway.verifyCredentials({
      credentials: input.credentials,
      ...(proxyUrl ? { proxyUrl } : {}),
    })
    zaloUid = verified.zaloUid
    avatar = avatar ?? verified.avatar
  }

  const webhookSecret = randomBytes(24).toString("hex")

  const created = await integrationZaloPersonalService.connect({
    workspaceId: input.workspaceId,
    name: input.name,
    zaloUid,
    avatar: avatar ?? null,
    proxyUrl: proxyUrl ?? null,
    webhookSecret,
    groupReplyConfig: input.groupReplyConfig ?? { mode: "all" },
    credentials: input.credentials,
  })

  try {
    await zaloPersonalGateway.startAccount({
      integrationId: created.id,
      zaloUid: created.zaloUid,
      credentials: input.credentials,
      webhookSecret,
      ...(proxyUrl ? { proxyUrl } : {}),
    })
  } catch (err) {
    // Compensate: a channel whose listener never started would receive no
    // messages while looking connected in the UI, so roll the insert back and
    // surface the failure (e.g. the gateway's account cap) to the caller.
    logger.error(
      { err, integrationId: created.id, zaloUid: created.zaloUid },
      "Failed to start Zalo personal gateway listener after connect",
    )
    await integrationZaloPersonalService
      .delete({ id: created.id, workspaceId: input.workspaceId })
      .catch((cleanupErr) => {
        logger.warn(
          {
            err: cleanupErr,
            integrationId: created.id,
            zaloUid: created.zaloUid,
          },
          "Failed to roll back Zalo personal integration after gateway start failure",
        )
      })
    throw err
  }

  return created
}

export async function updateZaloPersonalChannel(input: {
  workspaceId: string
  id: string
  name?: string
  proxyUrl?: string | null
  groupReplyConfig?: ZaloPersonalGroupReplyConfig
}) {
  const updated = await integrationZaloPersonalService.updateSettings({
    id: input.id,
    workspaceId: input.workspaceId,
    name: input.name,
    proxyUrl: input.proxyUrl,
    groupReplyConfig: input.groupReplyConfig,
  })
  return updated
}

/**
 * Adds every Zalo friend as a contact (even friends with no messages yet), then
 * adds every group as a contact + conversation (including groups Zalo returns
 * no history for), refreshing the name and avatar of contacts that already
 * exist so a Sync repairs names captured before the group lookup existed. Then
 * starts the background group history backfill on the gateway.
 */
export async function syncZaloPersonalChannel(input: {
  workspaceId: string
  id: string
}): Promise<{
  ok: boolean
  friends: { total: number; imported: number; updated: number }
  groups: { total: number; imported: number; updated: number }
  memberBackfillQueued: boolean
} | null> {
  const row = await integrationZaloPersonalService.findById({
    id: input.id,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  const { friends, groups } = await withSessionRestore(row, async () => ({
    ...(await zaloPersonalGateway.listFriends(row.zaloUid)),
    groups: await listGroupsForSync(row.zaloUid),
  }))
  const imported = await integrationZaloPersonalService.importFriends({
    id: row.id,
    workspaceId: input.workspaceId,
    friends,
  })
  if (!imported) {
    return null
  }
  const importedGroups = await integrationZaloPersonalService.importGroups({
    id: row.id,
    workspaceId: input.workspaceId,
    groups: groups.map((group) => ({
      // Must match what an inbound group message resolves to, or the message
      // would create a second contact for the same group.
      sourceId: toContactSourceId("group", group.groupId),
      name: group.name,
      ...(group.avatar ? { avatar: group.avatar } : {}),
    })),
  })
  if (!importedGroups) {
    return null
  }
  await zaloPersonalGroupService.upsertSyncedGroups({
    workspaceId: input.workspaceId,
    inboxId: row.inboxId,
    groups: groups.map((group) => ({
      groupId: group.groupId,
      name: group.name,
      ...(group.avatar ? { avatar: group.avatar } : {}),
    })),
  })
  let memberBackfillQueued = false
  try {
    await lowQueue.add(
      LowJobAction.zaloPersonalMemberBackfill,
      {
        type: LowJobAction.zaloPersonalMemberBackfill,
        data: {
          workspaceId: input.workspaceId,
          integrationId: row.id,
        },
      },
      { priority: LOW_BULK_PRIORITY },
    )
    memberBackfillQueued = true
  } catch (err) {
    logger.warn(
      { err, integrationId: row.id },
      "Failed to enqueue Zalo group member backfill",
    )
  }
  const { ok } = await withSessionRestore(row, () =>
    zaloPersonalGateway.syncAccount(row.zaloUid),
  )
  return {
    ok,
    friends: imported,
    groups: importedGroups,
    memberBackfillQueued,
  }
}

/**
 * Only a gateway that predates the group endpoint (404/405) is tolerated: a
 * rolling deploy can pair this builder with an older gateway, and failing the
 * whole Sync would cost the user their friend import and history backfill for
 * a capability that is simply not there yet. Everything else propagates —
 * notably 409, which `withSessionRestore` restores and retries, and upstream
 * failures, which must not look like "this account has no groups".
 */
function isMissingGroupEndpointError(error: unknown): boolean {
  return (
    error instanceof ZaloPersonalAPIException &&
    (error.httpStatusCode === 404 || error.httpStatusCode === 405)
  )
}

async function listGroupsForSync(
  zaloUid: string,
): Promise<Array<{ groupId: string; name: string; avatar?: string }>> {
  try {
    const { groups } = await zaloPersonalGateway.listGroups(zaloUid)
    return groups
  } catch (err) {
    if (!isMissingGroupEndpointError(err)) {
      throw err
    }
    logger.warn(
      { err, zaloUid },
      "Gateway does not expose the Zalo group listing yet; importing friends only",
    )
    return []
  }
}

const isSessionNotConnected = (error: unknown): boolean =>
  error instanceof ZaloPersonalAPIException && error.httpStatusCode === 409

/**
 * The gateway holds sessions in memory, so every gateway restart answers 409
 * until something starts the listener again. The worker's restore cron does
 * that in production, but cron is not part of local development and there is
 * always a window after a restart, so a user-triggered call restores its own
 * session and retries once — the self-heal the send path already does.
 */
async function withSessionRestore<T>(
  row: { id: string; workspaceId: string; zaloUid: string },
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (!isSessionNotConnected(error)) {
      throw error
    }
  }

  await restoreChannelSession(row)

  try {
    return await call()
  } catch (error) {
    if (isSessionNotConnected(error)) {
      // The session is still not serving this account, so the second 409 is
      // not news: name the action that fixes it.
      throw new ZaloPersonalAPIException(
        "Zalo Personal is still not connected after restoring the session. Retry in a minute; if it keeps failing, disconnect and reconnect the channel to log in again.",
        409,
      )
    }
    throw error
  }
}

async function restoreChannelSession(row: {
  id: string
  workspaceId: string
  zaloUid: string
}): Promise<void> {
  const status = await zaloPersonalGateway.getAccountStatus(row.zaloUid)
  if (status.tracked !== false) {
    // Tracked sessions are reconnecting with backoff, or need a human (expired
    // cookie, kicked by another login). Restarting one here would hammer Zalo
    // or kick the user's other device again; the retry reports the outcome.
    return
  }

  const stored = await integrationZaloPersonalService.getDecryptedCredentials({
    id: row.id,
    workspaceId: row.workspaceId,
  })
  if (!stored?.webhookSecret) {
    // Without a secret the builder rejects every webhook (fail closed), so a
    // session started now would silently drop all inbound messages.
    throw new ZaloPersonalAPIException(
      "The Zalo Personal channel has no stored webhook secret, so its session cannot be restored. Disconnect and reconnect the channel.",
      409,
    )
  }

  const { state } = await zaloPersonalGateway.startAccount({
    integrationId: row.id,
    zaloUid: row.zaloUid,
    credentials: stored.credentials,
    webhookSecret: stored.webhookSecret,
    ...(stored.proxyUrl ? { proxyUrl: stored.proxyUrl } : {}),
  })
  logger.info(
    { integrationId: row.id, zaloUid: row.zaloUid, state },
    "Restored Zalo personal gateway session for a sync request",
  )
}

export async function disconnectZaloPersonalChannel(input: {
  workspaceId: string
  id: string
}): Promise<void> {
  const deleted = await integrationZaloPersonalService.delete({
    id: input.id,
    workspaceId: input.workspaceId,
  })
  if (deleted) {
    try {
      await zaloPersonalGateway.stopAccount(deleted.zaloUid)
    } catch (err) {
      logger.warn(
        { err, zaloUid: deleted.zaloUid },
        "Failed to stop Zalo personal gateway listener on disconnect",
      )
    }
  }
}
