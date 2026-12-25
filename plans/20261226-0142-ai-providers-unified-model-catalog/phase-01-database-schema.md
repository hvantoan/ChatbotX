# Phase 01 — Database Schema & Repository (`WorkspaceAiModel`)

## Objective

Create the persistent `WorkspaceAiModel` table, Drizzle relations, repository methods, and generated migration SQL.

## Files to Create / Edit

1. **Create** `packages/database/src/schema/workspace-ai-model.ts`
   - Columns:
     - `...sharedColumns`
     - `workspaceId`: `bigintAsString().notNull().references(() => workspaceModel.id, { onDelete: "cascade", onUpdate: "cascade" })`
     - `provider`: `varchar(32).notNull()` (`openai | gemini | claude | deepseek | openrouter | muse | openaiCompatible`)
     - `integrationId`: `bigintAsString()` (nullable; set when `provider === "openaiCompatible"`)
     - `modelId`: `varchar(200).notNull()`
     - `label`: `varchar(200).notNull()`
     - `source`: `varchar(16).notNull().default("imported")` (`imported | custom`) — **write explicitly on every insert** (no reliance on TS default).
     - `enabled`: `boolean().notNull().default(true)` — **write explicitly on every insert**.
     - `capabilities`: `jsonb().$type<WorkspaceAiModelCapabilities>().notNull().default(sql`'{}'::jsonb`)`
       - Shape: `{ contextWindow?: number | string; maxOutputTokens?: number | string; supportsVision?: boolean; supportsTools?: boolean; supportsJsonMode?: boolean; supportsStreaming?: boolean; role?: "classify" | "llm" | "both" }`
   - Indexes:
     - `index("WorkspaceAiModel_workspaceId_idx").on(table.workspaceId)` (required for bounded workspace purge)
     - Unique expression index preventing duplicate `(workspaceId, provider, COALESCE(integrationId, 0), modelId)`
2. **Edit** `packages/database/src/schema/index.ts` — export `workspace-ai-model`.
3. **Create** `packages/database/src/relations/workspace-ai-model.ts` and **edit** `packages/database/src/relations/index.ts` (import AND spread per invariant 2).
4. **Create** `packages/database/src/repositories/workspace-ai-model/repository.ts` & `index.ts`:
   - `listByWorkspace({ workspaceId, provider?, integrationId?, enabledOnly? })`
   - `upsertImportedBatch({ workspaceId, provider, integrationId, models })` (on conflict: update `label`, preserve custom `capabilities` when existing `source === "custom"`)
   - `upsertCustom({ workspaceId, provider, integrationId, modelId, label, capabilities, enabled })`
   - `setEnabled({ workspaceId, id, enabled })`
   - `remove({ workspaceId, id })`
   - `removeByProvider({ workspaceId, provider, integrationId? })` (called when disconnecting a provider)
5. **Generate migration SQL** via `pnpm --filter @inboxos.io/database make:migration add_workspace_ai_model`.
   - Inspect generated SQL.
   - **STOP and ask user approval before running `db:migrate`.**

## Verification

- `pnpm --filter @inboxos.io/database check-types`
- Inspect generated SQL in `packages/database/drizzle/` (ensure `workspaceId` FK cascade + index + unique index are exact).
