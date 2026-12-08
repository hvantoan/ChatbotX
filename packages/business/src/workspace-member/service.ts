import {
  and,
  type DatabaseClient,
  db,
  eq,
  relationsFilterToSQL,
  sql,
} from "@inboxos.io/database/client"
import {
  ROOT_TENANT_ID,
  type WorkspaceMemberPermissions,
  workspaceMemberRoles,
} from "@inboxos.io/database/partials"
import {
  userRepository,
  type WorkspaceMemberPermissionsRow,
  workspaceMemberRepository,
} from "@inboxos.io/database/repositories"
import { workspaceMemberModel } from "@inboxos.io/database/schema"
import type {
  UserModel,
  WorkspaceMemberModel,
  WorkspaceModel,
} from "@inboxos.io/database/types"
import {
  getPaginationWithDefaults,
  likeContains,
} from "@inboxos.io/database/utils"
import { withCache } from "@inboxos.io/redis"
import { isPlaceholderEmail } from "@inboxos.io/utils/placeholder-email"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import {
  alreadyMemberException,
  InboxOSException,
  notFoundException,
  resellerWorkspaceNotSupportedException,
  teamMembersLimitReachedException,
} from "../errors"
import { logger } from "../logger"
import { tryRevokeWorkspaceMemberRealtimeConnections } from "../platform/realtime-broadcast"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { findOrProvisionRootUser } from "../user/provision-root-user"
import { workingHoursCacheTag } from "../working-hours/cache-tag"
import { workingHoursService } from "../working-hours/service"
import { workspaceUsageService } from "../workspace-usage/service"
import { resolveMemberPermissions } from "./permissions"

type ListWorkspaceMembersInput = {
  workspaceId: string
  page?: number | null
  perPage?: number | null
  keyword?: string | null
}

type WorkspaceMemberListRow = WorkspaceMemberModel & { user: UserModel }

type ListWorkspaceMembersResult = {
  data: WorkspaceMemberListRow[]
  pageCount: number
}

type WorkspaceMemberWithWorkspace = WorkspaceMemberModel & {
  workspace: WorkspaceModel
}

export const workspaceMemberCacheTag = (userId: string) =>
  `users:${userId}:workspace-members`

/** Tag of the cached workspace roster (`listByWorkspaceId` and the owner lookup). */
export const workspaceRosterCacheTag = (workspaceId: string) =>
  `workspaces:${workspaceId}:workspace-members`

/**
 * Every cache tag a member removal makes stale. `delete()` invalidates them
 * after its own commit; a caller that passes its own `tx` must invalidate this
 * same set after ITS commit (invalidating earlier would race the commit).
 */
export const workspaceMemberDeleteCacheTags = (
  workspaceId: string,
  userId: string | undefined,
): string[] => [
  workingHoursCacheTag(workspaceId),
  workspaceRosterCacheTag(workspaceId),
  ...(userId ? [workspaceMemberCacheTag(userId)] : []),
]

/**
 * Transaction-scoped advisory-lock key for one owner's `teamMembers` seats.
 *
 * Every admission that provisions a person and inserts their membership takes
 * this lock first, so the live quota count and the insert it guards are one
 * serialized step per owner: two overlapping requests can no longer both pass
 * the limit check, nor both insert the same user into the same workspace (the
 * table has no unique index on `(workspaceId, userId)`). Held until the
 * surrounding transaction commits, then released with it.
 */
const teamMembersAdmissionLockKey = (ownerId: string) =>
  `team-members:${ownerId}`

export class WorkspaceMemberService extends BaseService {
  async create(props: {
    tx?: DatabaseClient
    data: typeof workspaceMemberModel.$inferInsert
    /**
     * Count of `create` calls on this `tx` whose live `teamMembers` increment
     * actually landed — a caller inserting more than one member on the same
     * transaction (owner + N invited members) passes the same tracker object
     * to every call so `compensateWorkspaceQuotaConsumption` can roll back
     * the live counter by the right number if the transaction later fails.
     */
    teamMemberUsage?: { liveIncrementedCount: number }
  }): Promise<WorkspaceMemberModel> {
    const { tx = db, data } = props
    const [workspaceMember] = await tx
      .insert(workspaceMemberModel)
      .values(data)
      .returning()

    if (props.tx) {
      const liveIncremented = await workspaceUsageService.increment(
        data.workspaceId,
        "teamMembers",
        1,
        props.tx,
      )
      if (props.teamMemberUsage && liveIncremented) {
        props.teamMemberUsage.liveIncrementedCount += 1
      }
    } else {
      await workspaceUsageService
        .increment(data.workspaceId, "teamMembers")
        .catch((err) => {
          logger.warn(
            { err, workspaceId: data.workspaceId },
            "workspace usage team member increment failed",
          )
        })
    }

    return workspaceMember
  }

  /**
   * The invite dialog's "Create account" path: provisions a root-tenant user
   * with a mailed temporary password (or reuses an existing account) and adds
   * them to the workspace in one step, with no invitation link.
   *
   * `permissions` is resolved here through `resolveMemberPermissions`, the same
   * rule the invite-link action uses, so a caller cannot store an inconsistent
   * set (both contacts flags, or a non-full set in community edition).
   *
   * Ordering is deliberate. A reseller workspace is rejected before anything
   * else; the existing membership and the owner's team-member quota are then
   * re-checked INSIDE the advisory lock that also covers the insert (see
   * `teamMembersAdmissionLockKey`), so overlapping requests cannot create a
   * duplicate membership or overshoot the seat limit. `findOrProvisionRootUser`
   * mails before it inserts, so a failed SMTP send leaves no `User` row behind.
   */
  async createAccountAndAdd(props: {
    workspaceId: string
    /**
     * Explicit audit attribution: the acting member for a session call, or the
     * user the workspace token is attributed to. Omitted only by a caller that
     * has already established the ambient audit context.
     */
    actorUserId?: string
    email: string
    name?: string
    permissions: WorkspaceMemberPermissions
    /** Supplied by the app layer (`isCommunity()`); never read here. */
    communityEdition: boolean
  }): Promise<{
    memberId: string
    userId: string
    email: string
    created: boolean
  }> {
    const email = props.email.trim().toLowerCase()
    if (isPlaceholderEmail(email)) {
      throw new InboxOSException(
        "Email address is reserved and cannot be provisioned",
        "invalidEmail",
        400,
      )
    }

    const workspace = await db.query.workspaceModel.findFirst({
      where: { id: props.workspaceId },
      columns: { id: true, ownerId: true, tenantId: true },
    })
    if (!workspace) {
      throw notFoundException("Workspace not found")
    }
    if (workspace.tenantId !== ROOT_TENANT_ID) {
      throw resellerWorkspaceNotSupportedException()
    }

    // Admission is one serialized step per owner: the lock makes the
    // membership re-check, the quota re-check and the insert below atomic with
    // respect to any other admission for the same owner. Everything inside the
    // transaction — provisioning and its credentials mail included — rolls
    // back together, so a failed mail still leaves no `User` row.
    const admitted = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${teamMembersAdmissionLockKey(workspace.ownerId)}, 0))`,
      )

      const existing = await userRepository.findIdByEmail(
        { email, tenantId: ROOT_TENANT_ID },
        tx,
      )
      if (
        existing &&
        (await this.isMember({
          workspaceId: workspace.id,
          userId: existing.id,
          tx,
        }))
      ) {
        throw alreadyMemberException(email)
      }

      // Read-only gate, mirroring the invite-link action: the live `teamMembers`
      // usage is reconcile-counted from the membership tables, so no counter is
      // consumed here — only the display-only workspace usage, inside `create`.
      if (
        await quotaEnforcementService.hasReachedLimit({
          userId: workspace.ownerId,
          metric: "teamMembers",
          // Read on the admission transaction: the count must not compete with
          // it for a second pool connection.
          tx,
        })
      ) {
        throw teamMembersLimitReachedException()
      }

      const account = existing
        ? // An existing account keeps its own password: no account is created
          // and no credentials mail is sent, the person is only added here.
          { userId: existing.id, created: false }
        : // `findOrProvisionRootUser` raises its own typed error when the mail
          // cannot be sent, so an insert/DB failure is never mislabelled as one.
          await findOrProvisionRootUser(email, { name: props.name }, tx)

      const member = await this.create({
        tx,
        data: {
          workspaceId: workspace.id,
          userId: account.userId,
          role: workspaceMemberRoles.enum.agent,
          permissions: resolveMemberPermissions(props.permissions, {
            communityEdition: props.communityEdition,
          }),
        },
      })

      return {
        memberId: member.id,
        userId: account.userId,
        created: account.created,
      }
    })

    // Post-commit only: invalidating earlier would race the commit, and the
    // audit row must describe work that actually landed.
    await this.invalidateCacheTags([
      workspaceMemberCacheTag(admitted.userId),
      workspaceRosterCacheTag(workspace.id),
    ])
    await dispatchAuditRecord({
      action: "create",
      detail: admitted.created
        ? `created account + added member ${email}`
        : `added existing user ${email}`,
      userId: props.actorUserId,
      workspaceId: workspace.id,
    })

    return {
      memberId: admitted.memberId,
      userId: admitted.userId,
      email,
      created: admitted.created,
    }
  }

  async delete(props: {
    id: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ revokeWarning: boolean }> {
    const { id, workspaceId, tx = db } = props
    const member = await tx.query.workspaceMemberModel.findFirst({
      where: { id, workspaceId },
      with: { user: true },
    })
    const removeMember = async (client: DatabaseClient) => {
      await client
        .delete(workspaceMemberModel)
        .where(
          and(
            eq(workspaceMemberModel.id, id),
            eq(workspaceMemberModel.workspaceId, workspaceId),
          ),
        )
      if (member) {
        await workingHoursService.removeMembersForUsers({
          workspaceId,
          userIds: [member.userId],
          tx: client,
        })
      }
    }
    if (props.tx) {
      await removeMember(props.tx)
      return { revokeWarning: false }
    }

    await db.transaction(removeMember)
    await this.invalidateCacheTags(
      workspaceMemberDeleteCacheTags(workspaceId, member?.userId),
    )
    if (!member) {
      return { revokeWarning: false }
    }
    await workspaceUsageService
      .decrement(workspaceId, "teamMembers")
      .catch((err) => {
        logger.warn(
          { err, workspaceId },
          "workspace usage team member decrement failed",
        )
      })

    await this.audit(
      "delete",
      `removed ${member.user.name ?? member.user.email} from workspace`,
    )
    const revokeWarning = !(await tryRevokeWorkspaceMemberRealtimeConnections({
      workspaceId,
      userId: member.userId,
      reason: "deleted",
      errorMessage: "Failed to revoke removed member realtime connections",
    }))
    return { revokeWarning }
  }

  /**
   * Removes every membership of a user whose account is being deleted. The
   * caller owns the transaction and must invoke the returned post-commit work
   * only after that transaction succeeds.
   */
  async removeForAccountDeletion(props: {
    tx: DatabaseClient
    userId: string
  }): Promise<Pick<WorkspaceMemberModel, "userId" | "workspaceId">[]> {
    const members = await workspaceMemberRepository.deleteAllForUser(
      props.userId,
      props.tx,
    )
    for (const workspaceId of new Set(
      members.map((member) => member.workspaceId),
    )) {
      await workingHoursService.removeMembersForUsers({
        workspaceId,
        userIds: [props.userId],
        tx: props.tx,
      })
    }
    return members
  }

  async finalizeAccountDeletionMembershipRemovals(
    members: Pick<WorkspaceMemberModel, "userId" | "workspaceId">[],
  ): Promise<void> {
    const concurrency = 10
    for (let index = 0; index < members.length; index += concurrency) {
      const settled = await Promise.allSettled(
        members.slice(index, index + concurrency).map(async (member) => {
          await this.invalidateCacheTags(
            workspaceMemberDeleteCacheTags(member.workspaceId, member.userId),
          )
          await workspaceUsageService
            .decrement(member.workspaceId, "teamMembers")
            .catch((err) => {
              logger.warn(
                { err, workspaceId: member.workspaceId },
                "workspace usage team member decrement failed",
              )
            })
          await tryRevokeWorkspaceMemberRealtimeConnections({
            workspaceId: member.workspaceId,
            userId: member.userId,
            reason: "deleted",
            errorMessage:
              "Failed to revoke deleted account realtime connections",
          })
        }),
      )
      for (const result of settled) {
        if (result.status === "rejected") {
          logger.error(
            { err: result.reason },
            "account-deletion: membership cleanup failed",
          )
        }
      }
    }
  }

  async listByUserIdUncached(props: {
    tx?: DatabaseClient
    userId: string
  }): Promise<WorkspaceMemberWithWorkspace[]> {
    const { tx = db, userId } = props

    return await tx.query.workspaceMemberModel.findMany({
      where: {
        userId,
      },
      with: {
        workspace: true,
      },
    })
  }

  async listByUserId(props: {
    tx?: DatabaseClient
    userId: string
  }): Promise<WorkspaceMemberWithWorkspace[]> {
    const key = workspaceMemberCacheTag(props.userId)
    return await withCache(
      key,
      async () => await this.listByUserIdUncached(props),
      {
        tags: [workspaceMemberCacheTag(props.userId)],
      },
    )
  }

  async findOwnerUserIdByWorkspaceId(props: {
    tx?: DatabaseClient
    workspaceId: string
  }): Promise<string | undefined> {
    const { tx = db, workspaceId } = props
    const key = `workspaces:${workspaceId}:owner-user-id`

    return await withCache(
      key,
      async () => {
        const [row] = await tx
          .select({ userId: workspaceMemberModel.userId })
          .from(workspaceMemberModel)
          .where(
            and(
              eq(workspaceMemberModel.workspaceId, workspaceId),
              eq(workspaceMemberModel.role, workspaceMemberRoles.enum.owner),
            ),
          )
          .limit(1)

        return row?.userId
      },
      {
        tags: [
          `workspaces:${workspaceId}`,
          workspaceRosterCacheTag(workspaceId),
        ],
      },
    )
  }

  // Auth gate — membership must take effect immediately on removal, so this
  // intentionally skips withCache (unlike the list methods above). Does not
  // see platform-support access: that is a synthetic membership granted at
  // the call site when `isSupportAccessEnabled(workspace) && isSuperAdmin`,
  // never a real row here. See docs/support-access.md.
  async findMembership(props: {
    tx?: DatabaseClient
    workspaceId: string
    userId: string
  }): Promise<WorkspaceMemberWithWorkspace | undefined> {
    const { tx = db, workspaceId, userId } = props
    return await tx.query.workspaceMemberModel.findFirst({
      where: { workspaceId, userId },
      with: { workspace: true },
    })
  }

  // Auth gate — membership must take effect immediately on removal, so this
  // intentionally skips withCache (unlike the list methods above). See
  // findMembership for the platform-support-access note.
  async isMember(props: {
    tx?: DatabaseClient
    workspaceId: string
    userId: string
  }): Promise<boolean> {
    const { tx = db, workspaceId, userId } = props
    const [row] = await tx
      .select({ userId: workspaceMemberModel.userId })
      .from(workspaceMemberModel)
      .where(
        and(
          eq(workspaceMemberModel.workspaceId, workspaceId),
          eq(workspaceMemberModel.userId, userId),
        ),
      )
      .limit(1)
    return !!row
  }

  async listUserIdsByWorkspaceId(props: {
    tx?: DatabaseClient
    workspaceId: string
  }): Promise<string[]> {
    const { tx = db, workspaceId } = props
    const rows = await tx
      .select({ userId: workspaceMemberModel.userId })
      .from(workspaceMemberModel)
      .where(eq(workspaceMemberModel.workspaceId, workspaceId))

    return rows.map((row) => row.userId)
  }

  async listByWorkspaceId(props: {
    tx?: DatabaseClient
    workspaceId: string
  }): Promise<(WorkspaceMemberModel & { user: UserModel })[]> {
    const { tx = db, workspaceId } = props
    const key = workspaceRosterCacheTag(workspaceId)

    return await withCache(
      key,
      async () =>
        await tx.query.workspaceMemberModel.findMany({
          where: { workspaceId },
          with: {
            user: true,
          },
          orderBy: { createdAt: "asc" },
        }),
      {
        tags: [
          `workspaces:${workspaceId}`,
          workspaceRosterCacheTag(workspaceId),
        ],
      },
    )
  }

  /**
   * Bounded, uncached projection over WorkspaceMember.permissions for exactly
   * userIds — the ring-target snapshot's permissions read, which only needs
   * permissions for the already-bounded set of online user ids rather than the
   * whole cached roster listByWorkspaceId loads.
   */
  async listPermissionsByUserIds(props: {
    workspaceId: string
    userIds: string[]
    tx?: DatabaseClient
  }): Promise<WorkspaceMemberPermissionsRow[]> {
    return await workspaceMemberRepository.listPermissionsByUserIds(props)
  }

  /**
   * Durable "last came online" stamp for reporting only — Redis stays the sole
   * source of truth for live presence, so there's no matching "mark offline"
   * write. Silent no-op for a synthetic platform-support session (no real
   * WorkspaceMember row). Does not invalidate listByWorkspaceId's cache tag, so
   * a cached roster read can briefly serve a stale onlineSince/updatedAt.
   */
  async markOnlineBulk(props: {
    workspaceId: string
    userIds: string[]
    tx?: DatabaseClient
  }): Promise<void> {
    await workspaceMemberRepository.markOnlineBulk(props)
  }

  async findByWorkspaceIdAndUserId(input: {
    tx?: DatabaseClient
    workspaceId: string
    userId: string
  }): Promise<WorkspaceMemberModel | undefined> {
    const { tx = db, workspaceId, userId } = input

    return await tx.query.workspaceMemberModel.findFirst({
      where: {
        workspaceId,
        userId,
      },
    })
  }

  async findWithUserByWorkspaceIdAndUserId(input: {
    tx?: DatabaseClient
    workspaceId: string
    userId: string
  }): Promise<(WorkspaceMemberModel & { user: UserModel }) | undefined> {
    const { tx = db, workspaceId, userId } = input

    return await tx.query.workspaceMemberModel.findFirst({
      where: {
        workspaceId,
        userId,
      },
      with: {
        user: true,
      },
    })
  }

  /**
   * Bulk membership validation for round-robin allocation — returns just the
   * user ids from `userIds` that are actually members of the workspace.
   */
  async listExistingUserIds(props: {
    workspaceId: string
    userIds: string[]
    tx?: DatabaseClient
  }): Promise<{ userId: string }[]> {
    const { workspaceId, userIds, tx = db } = props
    if (userIds.length === 0) {
      return []
    }
    return await tx.query.workspaceMemberModel.findMany({
      where: { workspaceId, userId: { in: userIds } },
      columns: { userId: true },
    })
  }

  async findByIdOrFail(input: {
    tx?: DatabaseClient
    id: string
    workspaceId: string
  }): Promise<WorkspaceMemberModel> {
    const { tx = db, id, workspaceId } = input
    const member = await tx.query.workspaceMemberModel.findFirst({
      where: { id, workspaceId },
    })
    if (!member) {
      throw notFoundException("Workspace member not found")
    }
    return member
  }

  async update(input: {
    tx?: DatabaseClient
    id: string
    revokeRealtime?: boolean
    workspaceId: string
    data: Partial<typeof workspaceMemberModel.$inferInsert>
  }): Promise<{ id: string; revokeWarning: boolean } | undefined> {
    const { tx = db, id, workspaceId, data } = input
    const updated = await tx
      .update(workspaceMemberModel)
      .set(data)
      .where(
        and(
          eq(workspaceMemberModel.id, id),
          eq(workspaceMemberModel.workspaceId, workspaceId),
        ),
      )
      .returning({
        id: workspaceMemberModel.id,
        userId: workspaceMemberModel.userId,
      })
    const [row] = updated
    if (!row) {
      return
    }

    if (input.tx) {
      return { id: row.id, revokeWarning: false }
    }

    await this.invalidateCacheTags([
      workspaceMemberCacheTag(row.userId),
      workspaceRosterCacheTag(workspaceId),
    ])
    if (!input.revokeRealtime) {
      return { id: row.id, revokeWarning: false }
    }

    const revokeWarning = !(await tryRevokeWorkspaceMemberRealtimeConnections({
      workspaceId,
      userId: row.userId,
      reason: "reauth",
      errorMessage: "Failed to revoke workspace member realtime connections",
    }))
    return { id: row.id, revokeWarning }
  }

  async listPaginated(
    input: ListWorkspaceMembersInput,
  ): Promise<ListWorkspaceMembersResult> {
    const pagination = getPaginationWithDefaults(input)

    const where = {
      workspaceId: input.workspaceId,
      user: input.keyword
        ? {
            name: {
              ilike: likeContains(input.keyword),
            },
          }
        : undefined,
    }

    const [data, totalRows] = await Promise.all([
      db.query.workspaceMemberModel.findMany({
        ...pagination,
        where,
        with: {
          user: true,
        },
      }),
      db.$count(
        workspaceMemberModel,
        relationsFilterToSQL(workspaceMemberModel, where),
      ),
    ])
    const pageCount = Math.ceil(totalRows / pagination.limit)

    return { data, pageCount }
  }

  async findByIdWithUser(input: {
    id: string
    workspaceId: string
  }): Promise<WorkspaceMemberListRow | undefined> {
    return await db.query.workspaceMemberModel.findFirst({
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
      },
      with: {
        user: true,
      },
    })
  }

  /** Members of the workspace among `userIds`; `id` is the user id. */
  async listLabelsByUserIds(input: {
    workspaceId: string
    userIds: string[]
  }): Promise<{ id: string; name: string }[]> {
    if (input.userIds.length === 0) {
      return []
    }
    const members = await db.query.workspaceMemberModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        userId: { in: input.userIds },
      },
      columns: { userId: true },
      with: { user: { columns: { name: true } } },
    })
    return members.map((member) => ({
      id: member.userId,
      name: member.user?.name ?? "--",
    }))
  }
}

export const workspaceMemberService = new WorkspaceMemberService()
