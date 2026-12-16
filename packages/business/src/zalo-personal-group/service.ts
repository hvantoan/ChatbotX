import {
  and,
  db,
  eq,
  isNull,
  lte,
  notInArray,
  or,
  sql,
} from "@inboxos.io/database/client"
import type {
  ZaloPersonalGroupMembershipStatus,
  ZaloPersonalGroupRole,
} from "@inboxos.io/database/partials"
import {
  zaloPersonalGroupMemberModel,
  zaloPersonalGroupModel,
} from "@inboxos.io/database/schema"
import { createId } from "@inboxos.io/utils"

const GROUP_INSERT_CHUNK_SIZE = 200
const MEMBER_INSERT_CHUNK_SIZE = 500

const ROLE_ORDER: Record<ZaloPersonalGroupRole, number> = {
  owner: 0,
  admin: 1,
  member: 2,
}

export type ZaloPersonalSyncedGroupInput = {
  groupId: string
  name: string
  avatar?: string
}

export type ZaloPersonalGroupSnapshotInput = {
  group: {
    groupId: string
    name: string
    avatar?: string
    totalMember: number
    returnedCount: number
    isTruncated: boolean
    creatorId?: string
    adminIds: string[]
  }
  members: Array<{
    uid: string
    displayName: string
    zaloName: string
    avatar?: string
    role: ZaloPersonalGroupRole
  }>
}

export type ZaloPersonalGroupMemberRow = {
  uid: string
  displayName: string
  zaloName: string
  avatar: string | null
  role: ZaloPersonalGroupRole
  syncedAt: Date | null
}

export type ZaloPersonalGroupRow = {
  id: string
  workspaceId: string
  inboxId: string
  groupId: string
  name: string | null
  avatar: string | null
  totalMember: number
  returnedCount: number
  isTruncated: boolean
  creatorId: string | null
  adminIds: string[]
  membershipStatus: ZaloPersonalGroupMembershipStatus
  needsReconcile: boolean
  syncedAt: Date | null
  lastEventAt: Date | null
  snapshotStartedAt: Date | null
}

const sortMembers = <
  T extends { role: ZaloPersonalGroupRole; displayName: string },
>(
  members: T[],
): T[] =>
  [...members].sort(
    (a, b) =>
      ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
      a.displayName.localeCompare(b.displayName, "vi", {
        sensitivity: "base",
      }),
  )

export const zaloPersonalGroupService = {
  upsertSyncedGroups: async (input: {
    workspaceId: string
    inboxId: string
    groups: ZaloPersonalSyncedGroupInput[]
  }): Promise<void> => {
    if (input.groups.length === 0) {
      return
    }
    const syncedAt = new Date()
    for (
      let index = 0;
      index < input.groups.length;
      index += GROUP_INSERT_CHUNK_SIZE
    ) {
      const chunk = input.groups.slice(index, index + GROUP_INSERT_CHUNK_SIZE)
      await db
        .insert(zaloPersonalGroupModel)
        .values(
          chunk.map((group) => ({
            id: createId(),
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
            groupId: group.groupId,
            name: group.name,
            avatar: group.avatar ?? null,
            totalMember: 0,
            returnedCount: 0,
            isTruncated: false,
            creatorId: null,
            adminIds: [],
            membershipStatus: "active" as const,
            needsReconcile: false,
            syncedAt: null,
            lastEventAt: null,
            snapshotStartedAt: null,
          })),
        )
        .onConflictDoUpdate({
          target: [
            zaloPersonalGroupModel.inboxId,
            zaloPersonalGroupModel.groupId,
          ],
          set: {
            name: sql`excluded."name"`,
            avatar: sql`excluded."avatar"`,
            membershipStatus: "active",
            updatedAt: syncedAt,
          },
        })
    }
  },

  getGroupWithMembers: async (input: {
    workspaceId: string
    inboxId: string
    groupId: string
  }): Promise<{
    group: ZaloPersonalGroupRow
    members: ZaloPersonalGroupMemberRow[]
  } | null> => {
    const group = await db.query.zaloPersonalGroupModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        groupId: input.groupId,
      },
    })
    if (!group) {
      return null
    }
    const memberRows = await db
      .select()
      .from(zaloPersonalGroupMemberModel)
      .where(
        and(
          eq(zaloPersonalGroupMemberModel.workspaceId, input.workspaceId),
          eq(zaloPersonalGroupMemberModel.inboxId, input.inboxId),
          eq(zaloPersonalGroupMemberModel.groupId, input.groupId),
        ),
      )
    return {
      group,
      members: sortMembers(
        memberRows.map((member) => ({
          uid: member.memberUid,
          displayName: member.displayName,
          zaloName: member.zaloName,
          avatar: member.avatar,
          role: member.role,
          syncedAt: member.syncedAt,
        })),
      ),
    }
  },

  applyGroupSnapshot: async (input: {
    workspaceId: string
    inboxId: string
    snapshot: ZaloPersonalGroupSnapshotInput
    snapshotStartedAt: Date
    syncedAt?: Date
  }): Promise<void> => {
    const snapshotAt = input.syncedAt ?? new Date()
    const { snapshot, workspaceId, inboxId, snapshotStartedAt } = input
    await db.transaction(async (tx) => {
      const groupValues = {
        id: createId(),
        workspaceId,
        inboxId,
        groupId: snapshot.group.groupId,
        name: snapshot.group.name,
        avatar: snapshot.group.avatar ?? null,
        totalMember: snapshot.group.totalMember,
        returnedCount: snapshot.group.returnedCount,
        isTruncated: snapshot.group.isTruncated,
        creatorId: snapshot.group.creatorId ?? null,
        adminIds: snapshot.group.adminIds,
        membershipStatus: "active" as const,
        needsReconcile: false,
        syncedAt: snapshotAt,
        lastEventAt: null,
        snapshotStartedAt,
      }
      const [appliedGroup] = await tx
        .insert(zaloPersonalGroupModel)
        .values(groupValues)
        .onConflictDoUpdate({
          target: [
            zaloPersonalGroupModel.inboxId,
            zaloPersonalGroupModel.groupId,
          ],
          set: {
            name: snapshot.group.name,
            avatar: snapshot.group.avatar ?? null,
            totalMember: snapshot.group.totalMember,
            returnedCount: snapshot.group.returnedCount,
            isTruncated: snapshot.group.isTruncated,
            creatorId: snapshot.group.creatorId ?? null,
            adminIds: snapshot.group.adminIds,
            membershipStatus: "active",
            needsReconcile: false,
            syncedAt: snapshotAt,
            snapshotStartedAt,
            updatedAt: snapshotAt,
          },
          setWhere: sql`(${zaloPersonalGroupModel.lastEventAt} IS NULL OR ${zaloPersonalGroupModel.lastEventAt} <= ${snapshotStartedAt}) AND (${zaloPersonalGroupModel.snapshotStartedAt} IS NULL OR ${zaloPersonalGroupModel.snapshotStartedAt} <= ${snapshotStartedAt})`,
        })
        .returning({ id: zaloPersonalGroupModel.id })
      if (!appliedGroup) {
        return
      }

      const memberValues = snapshot.members.map((member) => ({
        id: createId(),
        workspaceId,
        inboxId,
        groupId: snapshot.group.groupId,
        memberUid: member.uid,
        displayName: member.displayName,
        zaloName: member.zaloName,
        avatar: member.avatar ?? null,
        role: member.role,
        syncedAt: snapshotAt,
        lastEventAt: null,
      }))
      for (
        let index = 0;
        index < memberValues.length;
        index += MEMBER_INSERT_CHUNK_SIZE
      ) {
        const chunk = memberValues.slice(
          index,
          index + MEMBER_INSERT_CHUNK_SIZE,
        )
        await tx
          .insert(zaloPersonalGroupMemberModel)
          .values(chunk)
          .onConflictDoUpdate({
            target: [
              zaloPersonalGroupMemberModel.inboxId,
              zaloPersonalGroupMemberModel.groupId,
              zaloPersonalGroupMemberModel.memberUid,
            ],
            set: {
              displayName: sql`excluded."displayName"`,
              zaloName: sql`excluded."zaloName"`,
              avatar: sql`excluded."avatar"`,
              role: sql`excluded."role"`,
              syncedAt: sql`excluded."syncedAt"`,
              updatedAt: snapshotAt,
            },
            setWhere: sql`${zaloPersonalGroupMemberModel.lastEventAt} IS NULL OR ${zaloPersonalGroupMemberModel.lastEventAt} <= ${snapshotStartedAt}`,
          })
      }

      if (snapshot.group.isTruncated) {
        return
      }
      const memberUids = snapshot.members.map((member) => member.uid)
      const absentGuard = or(
        isNull(zaloPersonalGroupMemberModel.lastEventAt),
        lte(zaloPersonalGroupMemberModel.lastEventAt, snapshotStartedAt),
      )
      await tx
        .delete(zaloPersonalGroupMemberModel)
        .where(
          and(
            eq(zaloPersonalGroupMemberModel.workspaceId, workspaceId),
            eq(zaloPersonalGroupMemberModel.inboxId, inboxId),
            eq(zaloPersonalGroupMemberModel.groupId, snapshot.group.groupId),
            memberUids.length > 0
              ? notInArray(zaloPersonalGroupMemberModel.memberUid, memberUids)
              : undefined,
            absentGuard,
          ),
        )
    })
  },

  markGroupNotFound: async (input: {
    workspaceId: string
    inboxId: string
    groupId: string
  }): Promise<void> => {
    await db
      .update(zaloPersonalGroupModel)
      .set({
        membershipStatus: "not_found",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(zaloPersonalGroupModel.workspaceId, input.workspaceId),
          eq(zaloPersonalGroupModel.inboxId, input.inboxId),
          eq(zaloPersonalGroupModel.groupId, input.groupId),
        ),
      )
  },

  listSyncedGroups: async (input: {
    workspaceId: string
    inboxId: string
  }): Promise<ZaloPersonalGroupRow[]> => {
    const rows = await db.query.zaloPersonalGroupModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      },
      orderBy: { name: "asc" },
    })
    return rows
  },
}
