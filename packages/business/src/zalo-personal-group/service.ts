import {
  and,
  db,
  eq,
  inArray,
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
  contactInboxModel,
  contactModel,
  zaloPersonalGroupMemberModel,
  zaloPersonalGroupModel,
} from "@inboxos.io/database/schema"
import { invalidateCacheByTags } from "@inboxos.io/redis"
import { createId } from "@inboxos.io/utils"
import { logger } from "../logger"
import {
  planZaloPersonalGroupEvent,
  type ZaloPersonalGroupEventInput,
} from "./group-event"

const GROUP_INSERT_CHUNK_SIZE = 200
const MEMBER_INSERT_CHUNK_SIZE = 500

/**
 * `sourceId` của contact nhóm, trùng với id mà tin nhắn nhóm dẫn xuất
 * (`group:<groupId>`). Business không import integration, nên hằng này phải
 * khớp `GROUP_THREAD_PREFIX` của integration.
 */
const GROUP_CONTACT_SOURCE_PREFIX = "group:"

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

  applyGroupEvent: async (input: {
    workspaceId: string
    inboxId: string
    accountUid: string
    event: ZaloPersonalGroupEventInput
  }): Promise<{
    status: "applied" | "ignored" | "out_of_order"
    reason?: string
    groupId: string
    needsReconcile: boolean
  }> => {
    const { workspaceId, inboxId, event } = input
    const group = await db.query.zaloPersonalGroupModel.findFirst({
      where: { workspaceId, inboxId, groupId: event.groupId },
    })
    if (!group) {
      return {
        status: "ignored",
        reason: "group_unknown",
        groupId: event.groupId,
        needsReconcile: false,
      }
    }
    const memberRows = await db
      .select()
      .from(zaloPersonalGroupMemberModel)
      .where(
        and(
          eq(zaloPersonalGroupMemberModel.workspaceId, workspaceId),
          eq(zaloPersonalGroupMemberModel.inboxId, inboxId),
          eq(zaloPersonalGroupMemberModel.groupId, event.groupId),
        ),
      )
    const plan = planZaloPersonalGroupEvent({
      event,
      accountUid: input.accountUid,
      group: {
        name: group.name,
        avatar: group.avatar,
        creatorId: group.creatorId,
        adminIds: group.adminIds ?? [],
        membershipStatus: group.membershipStatus,
        totalMember: group.totalMember,
        needsReconcile: group.needsReconcile,
        lastEventAt: group.lastEventAt,
      },
      members: memberRows.map((member) => ({
        uid: member.memberUid,
        displayName: member.displayName,
        zaloName: member.zaloName,
        avatar: member.avatar,
        role: member.role,
      })),
    })
    if (plan.status !== "applied") {
      return {
        status: plan.status,
        ...(plan.reason ? { reason: plan.reason } : {}),
        groupId: event.groupId,
        needsReconcile: plan.group.needsReconcile,
      }
    }

    const eventAt = event.time
    const now = new Date()
    let changedContactId: string | undefined

    await db.transaction(async (tx) => {
      const applied = await tx
        .update(zaloPersonalGroupModel)
        .set({
          name: plan.group.name,
          avatar: plan.group.avatar,
          creatorId: plan.group.creatorId,
          adminIds: plan.group.adminIds,
          totalMember: plan.group.totalMember,
          returnedCount: plan.group.returnedCount,
          needsReconcile: plan.group.needsReconcile,
          membershipStatus: plan.group.membershipStatus,
          lastEventAt: eventAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(zaloPersonalGroupModel.workspaceId, workspaceId),
            eq(zaloPersonalGroupModel.inboxId, inboxId),
            eq(zaloPersonalGroupModel.groupId, event.groupId),
            or(
              isNull(zaloPersonalGroupModel.lastEventAt),
              lte(zaloPersonalGroupModel.lastEventAt, eventAt),
            ),
          ),
        )
        .returning({ id: zaloPersonalGroupModel.id })
      /**
       * Một sự kiện mới hơn đã ghi trước: bỏ toàn bộ phần thành viên, nếu không
       * insert của sự kiện cũ sẽ hồi sinh thành viên mà sự kiện mới đã xoá.
       */
      if (applied.length === 0) {
        return
      }

      if (plan.deleteMembers.length > 0) {
        await tx
          .delete(zaloPersonalGroupMemberModel)
          .where(
            and(
              eq(zaloPersonalGroupMemberModel.workspaceId, workspaceId),
              eq(zaloPersonalGroupMemberModel.inboxId, inboxId),
              eq(zaloPersonalGroupMemberModel.groupId, event.groupId),
              inArray(
                zaloPersonalGroupMemberModel.memberUid,
                plan.deleteMembers,
              ),
              or(
                isNull(zaloPersonalGroupMemberModel.lastEventAt),
                lte(zaloPersonalGroupMemberModel.lastEventAt, eventAt),
              ),
            ),
          )
      }

      if (plan.upsertMembers.length > 0) {
        await tx
          .insert(zaloPersonalGroupMemberModel)
          .values(
            plan.upsertMembers.map((member) => ({
              id: createId(),
              workspaceId,
              inboxId,
              groupId: event.groupId,
              memberUid: member.uid,
              displayName: member.displayName,
              zaloName: member.zaloName,
              avatar: member.avatar,
              role: member.role,
              syncedAt: null,
              lastEventAt: eventAt,
            })),
          )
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
              lastEventAt: sql`excluded."lastEventAt"`,
              updatedAt: now,
            },
            setWhere: sql`${zaloPersonalGroupMemberModel.lastEventAt} IS NULL OR ${zaloPersonalGroupMemberModel.lastEventAt} <= ${eventAt}`,
          })
      }

      if (
        plan.contact.firstName !== undefined ||
        plan.contact.avatar !== undefined
      ) {
        const [contactInbox] = await tx
          .select({ contactId: contactInboxModel.contactId })
          .from(contactInboxModel)
          .where(
            and(
              eq(contactInboxModel.inboxId, inboxId),
              eq(
                contactInboxModel.sourceId,
                `${GROUP_CONTACT_SOURCE_PREFIX}${event.groupId}`,
              ),
            ),
          )
          .limit(1)
        if (contactInbox) {
          await tx
            .update(contactModel)
            .set(plan.contact)
            .where(eq(contactModel.id, contactInbox.contactId))
          changedContactId = contactInbox.contactId
        }
      }
    })

    if (changedContactId) {
      try {
        await invalidateCacheByTags([
          "contacts",
          `contacts:${workspaceId}`,
          `contacts:${changedContactId}`,
        ])
      } catch (err) {
        logger.warn(
          { err, workspaceId, contactId: changedContactId },
          "Zalo group event contact cache invalidation failed",
        )
      }
    }

    return {
      status: "applied",
      groupId: event.groupId,
      needsReconcile: plan.group.needsReconcile,
    }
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
