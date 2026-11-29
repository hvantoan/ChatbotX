import { sql } from "drizzle-orm"
import { jsonb, pgTable, uniqueIndex } from "drizzle-orm/pg-core"
import type { AIAgentProviderModels } from "../partials/ai"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * The workspace's default AI models, one row per workspace.
 *
 * `classifyModels` is the ordered fallback list every classifier (Master Agent
 * router, handoff re-entry, comment moderation, TikTok high-intent) runs on;
 * `llmModels` is the default for anything that generates a reply (AI agents,
 * Master Agent, flow LLM steps) that has no model list of its own. Both share
 * the `AIAgentProviderModels` shape, so the existing fallback loops consume
 * them unchanged. Empty arrays mean "no workspace default": each consumer
 * keeps its own behavior (an AI agent falls back to its own `models`).
 */
export const workspaceAiDefaultsModel = pgTable(
  "WorkspaceAiDefaults",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    classifyModels: jsonb()
      .$type<AIAgentProviderModels>()
      .notNull()
      .default(sql`[]`),
    llmModels: jsonb()
      .$type<AIAgentProviderModels>()
      .notNull()
      .default(sql`[]`),
  },
  (table) => [
    uniqueIndex("WorkspaceAiDefaults_workspaceId_key").on(table.workspaceId),
  ],
)
