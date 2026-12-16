import {
  integrationZaloPersonalService,
  type SanitizedZaloPersonalIntegration,
  zaloPersonalGroupService,
} from "@inboxos.io/business"
import type {
  ZaloPersonalGroupMembershipStatus,
  ZaloPersonalGroupRole,
} from "@inboxos.io/database/partials"
import { ZaloPersonalAPIException } from "@inboxos.io/integration-zalo-personal"
import { logger } from "@/lib/log"
import { zaloPersonalGateway } from "./gateway"

const STALE_AFTER_MS = 24 * 60 * 60 * 1000
const REFRESH_COOLDOWN_MS = 60 * 1000

const refreshCooldownByAccountGroup = new Map<string, number>()

export type ZaloPersonalGroupStaleReason =
  | "session_disconnected"
  | "rate_limited"
  | "upstream_error"

export type ZaloPersonalGroupMembersResponse = {
  group: {
    groupId: string
    name: string
    avatar: string | null
    totalMember: number
    returnedCount: number
    isTruncated: boolean
    creatorId: string | null
    adminIds: string[]
  }
  members: Array<{
    uid: string
    displayName: string
    zaloName: string
    avatar: string | null
    role: ZaloPersonalGroupRole
  }>
  syncedAt: Date | null
  isStale: boolean
  membershipStatus: ZaloPersonalGroupMembershipStatus
  staleReason?: ZaloPersonalGroupStaleReason
  refreshCooldownUntil?: Date
  memberBackfillQueued?: boolean
}

export type ZaloPersonalSyncedGroupResponse = {
  groupId: string
  name: string
  avatar: string | null
  totalMember: number
  returnedCount: number
  isTruncated: boolean
  syncedAt: Date | null
  membershipStatus: ZaloPersonalGroupMembershipStatus
}

const NOT_CONNECTED_MESSAGE =
  "Zalo Personal is not connected on the gateway. Retry in a minute, or disconnect and reconnect the channel to log in again."
const GROUP_NOT_FOUND_MESSAGE = "Zalo group was not found on this account."
const RATE_LIMITED_MESSAGE =
  "Zalo group member refresh is rate limited right now. The stored snapshot is shown when available."
const UPSTREAM_MESSAGE =
  "Unable to load Zalo group members right now. Retry in a minute."

const cooldownKey = (zaloUid: string, groupId: string): string =>
  `${zaloUid}:${groupId}`

const buildResponse = (
  data: NonNullable<
    Awaited<ReturnType<typeof zaloPersonalGroupService.getGroupWithMembers>>
  >,
  options?: {
    staleReason?: ZaloPersonalGroupStaleReason
    refreshCooldownUntil?: Date
  },
): ZaloPersonalGroupMembersResponse => {
  const { group, members } = data
  const now = Date.now()
  const isStale =
    group.syncedAt == null ||
    now - new Date(group.syncedAt).getTime() > STALE_AFTER_MS
  return {
    group: {
      groupId: group.groupId,
      name: group.name ?? `Group ${group.groupId}`,
      avatar: group.avatar,
      totalMember: group.totalMember,
      returnedCount: group.returnedCount,
      isTruncated: group.isTruncated,
      creatorId: group.creatorId,
      adminIds: group.adminIds,
    },
    members: members.map((member) => ({
      uid: member.uid,
      displayName: member.displayName,
      zaloName: member.zaloName,
      avatar: member.avatar,
      role: member.role,
    })),
    syncedAt: group.syncedAt,
    isStale,
    membershipStatus: group.membershipStatus,
    ...(options?.staleReason ? { staleReason: options.staleReason } : {}),
    ...(options?.refreshCooldownUntil
      ? { refreshCooldownUntil: options.refreshCooldownUntil }
      : {}),
  }
}

async function fetchAndStoreSnapshot(input: {
  row: SanitizedZaloPersonalIntegration
  groupId: string
  existing: NonNullable<
    Awaited<ReturnType<typeof zaloPersonalGroupService.getGroupWithMembers>>
  > | null
  refreshCooldownUntil?: Date
}): Promise<ZaloPersonalGroupMembersResponse> {
  const { row, groupId, existing, refreshCooldownUntil } = input
  const hasSnapshot = Boolean(existing?.group.syncedAt)
  const key = cooldownKey(row.zaloUid, groupId)
  const snapshotStartedAt = new Date()

  try {
    const snapshot = await zaloPersonalGateway.getGroupMembers(
      row.zaloUid,
      groupId,
      { refresh: true, priority: "interactive" },
    )
    const syncedAt = new Date()
    await zaloPersonalGroupService.applyGroupSnapshot({
      workspaceId: row.workspaceId,
      inboxId: row.inboxId,
      snapshot,
      snapshotStartedAt,
      syncedAt,
    })
    const fresh = await zaloPersonalGroupService.getGroupWithMembers({
      workspaceId: row.workspaceId,
      inboxId: row.inboxId,
      groupId,
    })
    if (fresh) {
      return buildResponse(fresh, { refreshCooldownUntil })
    }
    return {
      group: {
        groupId: snapshot.group.groupId,
        name: snapshot.group.name,
        avatar: snapshot.group.avatar ?? null,
        totalMember: snapshot.group.totalMember,
        returnedCount: snapshot.group.returnedCount,
        isTruncated: snapshot.group.isTruncated,
        creatorId: snapshot.group.creatorId ?? null,
        adminIds: snapshot.group.adminIds,
      },
      members: snapshot.members.map((member) => ({
        uid: member.uid,
        displayName: member.displayName,
        zaloName: member.zaloName,
        avatar: member.avatar ?? null,
        role: member.role,
      })),
      syncedAt,
      isStale: false,
      membershipStatus: "active",
      ...(refreshCooldownUntil ? { refreshCooldownUntil } : {}),
    }
  } catch (err) {
    const status =
      err instanceof ZaloPersonalAPIException ? err.httpStatusCode : 0
    if (status === 404) {
      if (existing) {
        await zaloPersonalGroupService.markGroupNotFound({
          workspaceId: row.workspaceId,
          inboxId: row.inboxId,
          groupId,
          snapshotStartedAt,
        })
        const fresh = await zaloPersonalGroupService.getGroupWithMembers({
          workspaceId: row.workspaceId,
          inboxId: row.inboxId,
          groupId,
        })
        if (fresh) {
          return buildResponse(fresh, { refreshCooldownUntil })
        }
      }
      throw new ZaloPersonalAPIException(GROUP_NOT_FOUND_MESSAGE, 404)
    }
    if (status === 409) {
      if (existing && hasSnapshot) {
        return buildResponse(existing, {
          staleReason: "session_disconnected",
          refreshCooldownUntil,
        })
      }
      throw new ZaloPersonalAPIException(NOT_CONNECTED_MESSAGE, 409)
    }
    if (status === 429) {
      const until =
        (err instanceof ZaloPersonalAPIException &&
        err.refreshCooldownUntil &&
        !Number.isNaN(Date.parse(err.refreshCooldownUntil))
          ? new Date(err.refreshCooldownUntil)
          : undefined) ??
        (refreshCooldownByAccountGroup.has(key)
          ? new Date(refreshCooldownByAccountGroup.get(key) ?? Date.now())
          : undefined)
      if (until && until.getTime() > Date.now()) {
        refreshCooldownByAccountGroup.set(key, until.getTime())
      }
      if (existing && hasSnapshot) {
        return buildResponse(existing, {
          staleReason: "rate_limited",
          refreshCooldownUntil: until,
        })
      }
      throw new ZaloPersonalAPIException(RATE_LIMITED_MESSAGE, 429, {
        retryAfterSeconds:
          err instanceof ZaloPersonalAPIException
            ? err.retryAfterSeconds
            : undefined,
        refreshCooldownUntil: until?.toISOString(),
      })
    }
    logger.warn(
      { err, integrationId: row.id, groupId },
      "Failed to fetch Zalo group member snapshot",
    )
    if (existing && hasSnapshot) {
      return buildResponse(existing, {
        staleReason: "upstream_error",
        refreshCooldownUntil,
      })
    }
    throw new ZaloPersonalAPIException(UPSTREAM_MESSAGE, 503)
  }
}

async function getStoredMembersForIntegration(input: {
  row: SanitizedZaloPersonalIntegration
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse | null> {
  const existing = await zaloPersonalGroupService.getGroupWithMembers({
    workspaceId: input.row.workspaceId,
    inboxId: input.row.inboxId,
    groupId: input.groupId,
  })
  return existing ? buildResponse(existing) : null
}

async function refreshMembersForIntegration(input: {
  row: SanitizedZaloPersonalIntegration
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse> {
  const { row, groupId } = input
  const existing = await zaloPersonalGroupService.getGroupWithMembers({
    workspaceId: row.workspaceId,
    inboxId: row.inboxId,
    groupId,
  })
  const hasSnapshot = Boolean(existing?.group.syncedAt)
  const now = Date.now()
  const key = cooldownKey(row.zaloUid, groupId)
  const cooldownUntil = refreshCooldownByAccountGroup.get(key)

  if (cooldownUntil && cooldownUntil > now) {
    const until = new Date(cooldownUntil)
    if (existing && hasSnapshot) {
      return buildResponse(existing, {
        staleReason: "rate_limited",
        refreshCooldownUntil: until,
      })
    }
    throw new ZaloPersonalAPIException(RATE_LIMITED_MESSAGE, 429, {
      retryAfterSeconds: Math.max(1, Math.ceil((cooldownUntil - now) / 1000)),
      refreshCooldownUntil: until.toISOString(),
    })
  }

  const refreshCooldownUntil = new Date(now + REFRESH_COOLDOWN_MS)
  refreshCooldownByAccountGroup.set(key, refreshCooldownUntil.getTime())

  return await fetchAndStoreSnapshot({
    row,
    groupId,
    existing,
    refreshCooldownUntil,
  })
}

export async function getZaloPersonalGroupMembers(input: {
  workspaceId: string
  integrationId: string
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse | null> {
  const row = await integrationZaloPersonalService.findById({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  return await getStoredMembersForIntegration({
    row,
    groupId: input.groupId,
  })
}

export async function getZaloPersonalGroupMembersByInbox(input: {
  workspaceId: string
  inboxId: string
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse | null> {
  const row = await integrationZaloPersonalService.findByInboxId({
    inboxId: input.inboxId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  return await getStoredMembersForIntegration({
    row,
    groupId: input.groupId,
  })
}

export async function refreshZaloPersonalGroupMembers(input: {
  workspaceId: string
  integrationId: string
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse | null> {
  const row = await integrationZaloPersonalService.findById({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  return await refreshMembersForIntegration({
    row,
    groupId: input.groupId,
  })
}

export async function refreshZaloPersonalGroupMembersByInbox(input: {
  workspaceId: string
  inboxId: string
  groupId: string
}): Promise<ZaloPersonalGroupMembersResponse | null> {
  const row = await integrationZaloPersonalService.findByInboxId({
    inboxId: input.inboxId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  return await refreshMembersForIntegration({
    row,
    groupId: input.groupId,
  })
}

export async function listZaloPersonalSyncedGroups(input: {
  workspaceId: string
  integrationId: string
}): Promise<ZaloPersonalSyncedGroupResponse[] | null> {
  const row = await integrationZaloPersonalService.findById({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  const groups = await zaloPersonalGroupService.listSyncedGroups({
    workspaceId: input.workspaceId,
    inboxId: row.inboxId,
  })
  return groups.map((group) => ({
    groupId: group.groupId,
    name: group.name ?? `Group ${group.groupId}`,
    avatar: group.avatar,
    totalMember: group.totalMember,
    returnedCount: group.returnedCount,
    isTruncated: group.isTruncated,
    syncedAt: group.syncedAt,
    membershipStatus: group.membershipStatus,
  }))
}

export async function listZaloPersonalSyncedGroupsByInbox(input: {
  workspaceId: string
  inboxId: string
}): Promise<ZaloPersonalSyncedGroupResponse[] | null> {
  const row = await integrationZaloPersonalService.findByInboxId({
    inboxId: input.inboxId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    return null
  }
  const groups = await zaloPersonalGroupService.listSyncedGroups({
    workspaceId: input.workspaceId,
    inboxId: row.inboxId,
  })
  return groups.map((group) => ({
    groupId: group.groupId,
    name: group.name ?? `Group ${group.groupId}`,
    avatar: group.avatar,
    totalMember: group.totalMember,
    returnedCount: group.returnedCount,
    isTruncated: group.isTruncated,
    syncedAt: group.syncedAt,
    membershipStatus: group.membershipStatus,
  }))
}
