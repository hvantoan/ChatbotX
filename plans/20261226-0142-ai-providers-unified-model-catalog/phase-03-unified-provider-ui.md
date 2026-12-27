# Phase 03 — Unified Provider Management UI (`/settings/ai-providers`)

## Objective

Implement the Approach A single-screen provider management UI validated in `settings-v2-prototype.html` — add/edit/disconnect providers and load/import/add custom models without leaving `/settings/ai-providers`.

## Files to Create / Edit

1. **Create** `apps/builder/src/features/ai-providers/components/add-provider-modal.tsx`
   - Unified dialog triggered by **`+ Thêm provider`**.
   - `ComboboxField` / `Autocomplete` to pick Provider (`openai`, `gemini`, `claude`, `deepseek`, `openrouter`, `muse`, `openaiCompatible`).
   - Renders `API Key` (+ `Tên hiển thị`, `Base URL`, `Default Model` when `openaiCompatible` is selected).
   - Dispatches the matching existing connect action (`connectOpenAIAction`, `connectGeminiAction`, `connectClaudeAction`, `connectDeepseekAction`, `connectOpenrouterAction`, `connectMuseAction`, or `connectOpenaiCompatibleAction`).
   - On success: closes modal, shows toast, runs `router.refresh()` (URL stays `/settings/ai-providers`).
2. **Create** `apps/builder/src/features/ai-providers/components/import-models-modal.tsx`
   - Triggered by **`Tải & Import`** on each connected provider row.
   - Calls `orpc.aiProvidersAPIs.listAiProviderModelsAPI` (reuses existing SSRF-guarded `fetchGuarded`!).
   - Search box, **`Chọn tất cả`**, checkboxes for each upstream model (marking already-imported rows as `Đã có`).
   - Submit calls `importWorkspaceAiModelsAPI` and invalidates `listWorkspaceAiModelsAPI` query cache.
3. **Create** `apps/builder/src/features/ai-providers/components/manual-model-modal.tsx`
   - Triggered by **`+ Thủ công`** on each connected provider row (and `Sửa` on existing custom models).
   - Fields: `modelId`, `label`, `contextWindow`, `maxOutputTokens`, `role` (`both | classify | llm`), checkboxes (`supportsVision`, `supportsTools`, `supportsJsonMode`).
   - Calls `upsertWorkspaceAiModelAPI` and invalidates query cache.
4. **Create** `apps/builder/src/features/ai-providers/components/connected-providers-card.tsx`
   - Displays **only connected providers** with health pill (`Ổn định`, `Cảnh báo`, `Sai API Key`), imported model count badge, **`Tải & Import`**, **`+ Thủ công`**, **`Test`** (`testAiProviderConnectionAction`), and **`Xóa`**.
   - Expandable panel lists persisted `WorkspaceAiModel` rows for that provider with capability badges (`Vision`, `Tools`, `128k`, `Thủ công`), enable/disable toggle, and delete action.
5. **Update** `apps/builder/src/app/space/[workspaceId]/(settings)/settings/ai-providers/page.tsx` & `ai-providers-accordion-shell.tsx`:
   - Index route renders the unified V2 screen (`+ Thêm provider` header + `Workspace defaults` + `Nhà cung cấp đã kết nối`).
   - Sub-routes `/settings/ai-providers/<slug>` remain intact with back button for bookmark compatibility.
6. **Update** `apps/builder/messages/en.json` & `vi.json` with all new labels/messages (100% i18n, zero hardcoded strings).

## Verification

- `pnpm --filter builder lint` (`i18n:check`)
- `node scripts/check-comments.mjs --diff HEAD`
- `pnpm --filter builder check-types`
