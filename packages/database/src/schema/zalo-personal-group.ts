import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  type ZaloPersonalGroupMembershipStatus,
  type ZaloPersonalGroupRole,
  zaloPersonalGroupMembershipStatuses,
  zaloPersonalGroupRoles,
} from "../partials/zalo-personal-group"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const zaloPersonalGroupMembershipStatusEnum = pgEnum(
  "zaloPersonalGroupMembershipStatus",
  zaloPersonalGroupMembershipStatuses.options as [
    ZaloPersonalGroupMembershipStatus,
    ...ZaloPersonalGroupMembershipStatus[],
  ],
)

export const zaloPersonalGroupRoleEnum = pgEnum(
  "zaloPersonalGroupRole",
  zaloPersonalGroupRoles.options as [
    ZaloPersonalGroupRole,
    ...ZaloPersonalGroupRole[],
  ],
)

export const zaloPersonalGroupModel = pgTable(
  "ZaloPersonalGroup",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    groupId: text().notNull(),
    name: text(),
    avatar: text(),
    totalMember: integer().notNull(),
    returnedCount: integer().notNull(),
    isTruncated: boolean().notNull(),
    creatorId: text(),
    adminIds: jsonb().$type<string[]>().notNull(),
    membershipStatus: zaloPersonalGroupMembershipStatusEnum()
      .$type<ZaloPersonalGroupMembershipStatus>()
      .notNull(),
    needsReconcile: boolean().notNull(),
    syncedAt: timestamp(timestampConfig),
    lastEventAt: timestamp(timestampConfig),
    snapshotStartedAt: timestamp(timestampConfig),
    metadataEventAt: timestamp(timestampConfig),
  },
  (table) => [
    index("ZaloPersonalGroup_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("ZaloPersonalGroup_inboxId_idx").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("ZaloPersonalGroup_inboxId_groupId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
      table.groupId.asc().nullsLast(),
    ),
  ],
)

export const zaloPersonalGroupMemberModel = pgTable(
  "ZaloPersonalGroupMember",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    groupId: text().notNull(),
    memberUid: text().notNull(),
    displayName: text().notNull(),
    zaloName: text().notNull(),
    avatar: text(),
    role: zaloPersonalGroupRoleEnum().$type<ZaloPersonalGroupRole>().notNull(),
    syncedAt: timestamp(timestampConfig),
    lastEventAt: timestamp(timestampConfig),
  },
  (table) => [
    index("ZaloPersonalGroupMember_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    index("ZaloPersonalGroupMember_inboxId_idx").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    uniqueIndex("ZaloPersonalGroupMember_inboxId_groupId_memberUid_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
      table.groupId.asc().nullsLast(),
      table.memberUid.asc().nullsLast(),
    ),
  ],
)
