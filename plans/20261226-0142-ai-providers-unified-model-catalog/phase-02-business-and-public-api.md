# Phase 02 — Business Service & Public oRPC API

## Objective

Expose persistent `WorkspaceAiModel` operations through `@inboxos.io/business` and public oRPC procedures (`api/public.ts`), following invariant 9 and invariant 23.

## Files to Create / Edit

1. **Create** `packages/business/src/workspace-ai-model/types.ts`, `service.ts`, `index.ts`:
   - Export `workspaceAiModelService`:
     - `list({ workspaceId, provider?, integrationId?, enabledOnly? })`
     - `importModels({ workspaceId, provider, integrationId?, models })`
     - `upsertCustomModel({ workspaceId, provider, integrationId?, modelId, label, capabilities, enabled })`
     - `toggleModel({ workspaceId, id, enabled })`
     - `deleteModel({ workspaceId, id })`
   - Export from `packages/business/src/index.ts`.
   - Add narrow Vitest unit tests under `packages/business/src/workspace-ai-model/__tests__/service.test.ts` (mocked repository: import preserves custom capabilities, disconnect cleanup, workspace scoping).
2. **Edit** `apps/builder/src/features/ai-providers/api/public.ts` & `private.ts`:
   - Add public procedures (with Zod input/output, `.route()`, and `mcpSpec` metadata):
     - `listWorkspaceAiModelsAPI`
     - `importWorkspaceAiModelsAPI`
     - `upsertWorkspaceAiModelAPI`
     - `toggleWorkspaceAiModelAPI`
     - `deleteWorkspaceAiModelAPI`
   - Both private/UI actions and public procedures call the exact same `workspaceAiModelService` methods.
3. **Run `cli-mcp-docs` skill check** to keep CLI/MCP docs in sync and verify no command-name collisions.

## Verification

- `pnpm --filter @inboxos.io/business test`
- `pnpm --filter @inboxos.io/business check-types`
- `pnpm --filter builder check-types`
