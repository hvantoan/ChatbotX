import { sql } from "drizzle-orm"
import { boolean, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * Per-workspace configuration of the Master Agent — deliberately NOT an
 * `AIAgent` row: the Master Agent is a workspace-level operator assistant with
 * its own tool surface (the public API catalog), not a customer-facing chat
 * agent. One row per workspace; a missing row means "never configured" and the
 * worker treats the agent as disabled.
 *
 * `llmModels` and `classifyModels` share the `AIAgentProviderModels` shape
 * (provider + model id, or an openai-compatible integration reference): the
 * agent runs on the workspace's connected AI integrations, tried in order like
 * any other agent. An empty list means "inherit the workspace default" — the
 * LLM list from `WorkspaceAiDefaults.llmModels`, the classify list from
 * `WorkspaceAiDefaults.classifyModels`.
 */
export const masterAgentConfigModel = pgTable(
  "MasterAgentConfig",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    /**
     * Reply models, tried in order; empty = inherit the workspace LLM default.
     * The physical column stays `models`: the original `master_agent` migration
     * is not on `main` yet, and renaming it would buy nothing but a destructive
     * DDL step on every dev database that already applied it.
     */
    llmModels: jsonb("models").array().notNull().default(sql`[]`),
    /**
     * Models for the turn's cheap classify/router call; empty = inherit the
     * classify default.
     *
     * `sql`ARRAY[]::jsonb[]``, not `sql`[]``: drizzle-kit renders the bare `[]`
     * for an array column as `DEFAULT '[]'::jsonb[]`, which PostgreSQL rejects
     * (`"[" must introduce explicitly-specified array dimensions`). Same shape
     * as `AIAgent.actionRules`.
     */
    classifyModels: jsonb().array().notNull().default(sql`ARRAY[]::jsonb[]`),
    /** Extra instructions appended after the built-in system prompt. */
    prompt: text(),
    enabled: boolean().notNull().default(false),
    /**
     * When true, operations whose hitl policy is `confirm_diff` run without
     * waiting for approval. `confirm_outbound` and `confirm_destructive`
     * always wait — this flag can never relax them.
     */
    autoApproveDiff: boolean().notNull().default(false),
  },
  (table) => [
    uniqueIndex("MasterAgentConfig_workspaceId_key").on(table.workspaceId),
  ],
)
