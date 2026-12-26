import { sql } from "drizzle-orm"
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type AiStyleMetrics,
  type AiStyleProfileStatus,
  type AiStyleRules,
  type AiStyleSourceStats,
  aiStyleProfileStatuses,
} from "../partials/ai-style"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const aiStyleProfileStatus = pgEnum(
  "aiStyleProfileStatus",
  aiStyleProfileStatuses.options as [string, ...string[]],
)

/** Hồ sơ phong cách trả lời L1/L2 theo từng kênh (`inboxId`) hoặc toàn workspace (`inboxId IS NULL`). */
export const aiStyleProfileModel = pgTable(
  "AIStyleProfile",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    version: integer().notNull(),
    status: aiStyleProfileStatus().$type<AiStyleProfileStatus>().notNull(),
    metrics: jsonb().$type<AiStyleMetrics>().notNull(),
    rules: jsonb().$type<AiStyleRules>().notNull(),
    sourceStats: jsonb().$type<AiStyleSourceStats>().notNull(),
    scanRunId: text(),
    createdById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    index("AIStyleProfile_workspaceId_inboxId_status_idx").on(
      table.workspaceId,
      table.inboxId,
      table.status,
    ),
    uniqueIndex("AIStyleProfile_workspace_global_version_key")
      .on(table.workspaceId, table.version)
      .where(sql`${table.inboxId} IS NULL`),
    uniqueIndex("AIStyleProfile_workspace_inbox_version_key")
      .on(table.workspaceId, table.inboxId, table.version)
      .where(sql`${table.inboxId} IS NOT NULL`),
    uniqueIndex("AIStyleProfile_workspace_scanRunId_key")
      .on(table.workspaceId, table.scanRunId)
      .where(sql`${table.scanRunId} IS NOT NULL`),
    index("AIStyleProfile_inboxId_idx")
      .on(table.inboxId)
      .where(sql`${table.inboxId} IS NOT NULL`),
    index("AIStyleProfile_createdById_idx")
      .on(table.createdById)
      .where(sql`${table.createdById} IS NOT NULL`),
  ],
)
