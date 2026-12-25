# Phase 04 — Wire `MultiModelAutocomplete` & End-to-End QA

## Objective

Switch `Workspace defaults` (`MultiModelAutocomplete`) from live per-provider `/models` fetching to the instant, persisted `WorkspaceAiModel` catalog, and verify everything end-to-end.

## Files to Edit

1. **Edit** `apps/builder/src/features/ai-providers/components/multi-model-autocomplete.tsx`:
   - Replace parallel `useQueries(listAiProviderModelsAPI)` with a **single** query to `listWorkspaceAiModelsAPI({ workspaceId, enabledOnly: true })`.
   - Render capability badges (`Vision`, `Tools`, `contextWindow`) right inside the autocomplete dropdown options.
   - Keep provider filter chips (computed from configured/enabled sources only) and ordered chip list (`1. OpenAI · gpt-4o-mini`) with `< >` reorder and `×` remove.
   - Keep long field descriptions hidden inside the `i` tooltip icon.
   - When no imported models exist yet, show a clear inline hint pointing to `Tải & Import` / `+ Thủ công` below.
2. **Edit** `apps/builder/src/features/ai-providers/components/ai-defaults-form.tsx`:
   - Pass persisted `initialModels` (or query cache hydrated from server) so the dropdown opens with **0ms API latency**.
3. **Keep `MasterAgentConfigForm`'s `ModelFallbackListField` intact** (outside scope unless requested later).

## Verification

- `pnpm --filter builder lint` (`i18n:check`)
- `node scripts/check-comments.mjs --diff HEAD`
- `pnpm --filter builder check-types`
- Live browser QA on `http://localhost:3123/space/11839529077845757/settings/ai-providers`:
  - Open `+ Thêm provider` modal (verify no URL navigation)
  - Verify `Tải & Import` and `+ Thủ công` modals open, validate, and show crisp Minimal UI layout
  - Verify `Workspace defaults` opens instantaneously with provider filters, capability badges, and tooltip icons
  - Verify zero console errors and zero HTTP 4xx/5xx responses
