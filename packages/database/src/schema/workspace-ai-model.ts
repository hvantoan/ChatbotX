import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  jsonb,
  pgTable,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core"
import type {
  WorkspaceAiModelCapabilities,
  WorkspaceAiModelProvider,
  WorkspaceAiModelSource,
} from "../partials/ai"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * Danh mục model AI đã lưu trữ cho từng workspace.
 */
export const workspaceAiModelModel = pgTable(
  "WorkspaceAiModel",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    provider: varchar({ length: 32 })
      .$type<WorkspaceAiModelProvider>()
      .notNull(),
    integrationId: bigintAsString(),
    modelId: varchar({ length: 200 }).notNull(),
    label: varchar({ length: 200 }).notNull(),
    source: varchar({ length: 16 })
      .$type<WorkspaceAiModelSource>()
      .notNull()
      .default("imported"),
    enabled: boolean().notNull().default(true),
    capabilities: jsonb()
      .$type<WorkspaceAiModelCapabilities>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    index("WorkspaceAiModel_workspaceId_idx").on(table.workspaceId),
    uniqueIndex("WorkspaceAiModel_workspace_provider_integration_model_key").on(
      table.workspaceId,
      table.provider,
      sql`COALESCE(${table.integrationId}, 0)`,
      table.modelId,
    ),
  ],
)
