---
title: "Unified AI Providers & Persistent Model Catalog"
slug: "ai-providers-unified-model-catalog"
status: "draft"
created: "2026-12-26"
prototype: "settings-v2-prototype.html"
---

# Plan: Unified AI Providers & Persistent Model Catalog

Implement the approved **Approach A** UI and persistent model import/caching flow on `/space/[workspaceId]/settings/ai-providers`, matching the interactive prototype validated in `settings-v2-prototype.html`.

## Outcome

- Users manage all AI providers on **one screen** (`/settings/ai-providers`) without switching tabs/routes: click **`+ Thêm provider`**, pick a built-in provider (`OpenAI`, `Gemini`, `Claude`, `DeepSeek`, `OpenRouter`, `Muse`) or `OpenAI Compatible`, enter the API key (+ `name` / `baseURL` for compatible), and save in place.
- Each connected provider offers **`Tải & Import`** (fetch live `/models`, multi-select which models to import into DB) and **`+ Thủ công`** (add a custom model with supported capabilities: `contextWindow`, `maxOutputTokens`, `role`, `vision`, `tools`, `jsonMode`).
- **`Workspace defaults`** (`MultiModelAutocomplete`) reads **instantly** from persisted, enabled `WorkspaceAiModel` rows with capability badges and provider filtering inside the autocomplete.

## Constraints & Repository Invariants

- **Migration safety:** Generate migration SQL (`make:migration`), inspect it, and **wait for explicit user approval before running `db:migrate`**.
- **Layer chain (invariant 9):** `action | API handler → service (@inboxos.io/business) → repository (@inboxos.io/database/repositories) → DB`.
- **Relations (invariant 2):** Adding `WorkspaceAiModel` requires importing AND spreading its relations in `packages/database/src/relations/index.ts`.
- **Workspace purge (invariant 24):** Index `workspaceId` FK with `onDelete: "cascade"`.
- **Agent-first (invariant 23):** Ship public oRPC procedures in `apps/builder/src/features/ai-providers/api/public.ts` before/alongside UI, and run `cli-mcp-docs` checklist afterward.
- **i18n (invariant 7) & comments (invariant 26):** All user-facing strings in `en.json` + `vi.json`; no code comments except Vietnamese JSDoc.
- **Backwards compatibility:** Keep existing `/settings/ai-providers/<slug>` routes working for bookmarks/deep links. Keep `MasterAgentConfigForm`'s `ModelFallbackListField` intact.

## Architecture Flow

```mermaid
flowchart LR
  UI["/settings/ai-providers"] --> AddModal["+ Add Provider Modal"]
  AddModal --> ConnectActions["Existing connect actions (6 built-in + compatible)"]
  UI --> ImportModal["Load & Import Modal"]
  ImportModal --> LiveModels["listAiProviderModelsAPI (fetchGuarded + SSRF guard)"]
  ImportModal --> PublicAPI["Public oRPC: workspaceAiModels.*"]
  ManualModal["+ Manual Model Modal"] --> PublicAPI
  PublicAPI --> Service["workspaceAiModelService (@inboxos.io/business)"]
  Service --> Repo["workspaceAiModelRepository (@inboxos.io/database)"]
  Repo --> Table[("WorkspaceAiModel (PostgreSQL)")]
  Defaults["MultiModelAutocomplete (Workspace defaults)"] --> PublicAPI
```

## Phases

| Phase | File | Scope | Verification |
|---|---|---|---|
| **01** | [phase-01-database-schema.md](./phase-01-database-schema.md) | `WorkspaceAiModel` schema, relations, repository, migration SQL generation (await approval to apply) | `db:check-drift` (after migration) & `@inboxos.io/database check-types` |
| **02** | [phase-02-business-and-public-api.md](./phase-02-business-and-public-api.md) | `workspaceAiModelService`, unit tests, public oRPC procedures (`list`, `import`, `upsertCustom`, `toggle`, `delete`), `cli-mcp-docs` check | `@inboxos.io/business` tests + `builder check-types` |
| **03** | [phase-03-unified-provider-ui.md](./phase-03-unified-provider-ui.md) | Unified `+ Thêm provider` modal, connected providers card, `Tải & Import` modal, `+ Thủ công` modal, expandable imported models list, i18n | `builder lint` (`i18n:check`) + `check-comments` + `builder check-types` |
| **04** | [phase-04-multi-model-integration-and-qa.md](./phase-04-multi-model-integration-and-qa.md) | Wire `MultiModelAutocomplete` to persisted `WorkspaceAiModel` rows with capability badges, verify fallback safety & live visual QA on `http://localhost:3123` | Visual QA + `pnpm --filter builder check-types` + `pnpm lint` |

## Acceptance Criteria

- [ ] `WorkspaceAiModel` schema + relations + migration SQL generated, reviewed, and approved before applying locally.
- [ ] All 5 public oRPC procedures exposed under `aiProvidersAPIs` in `apps/builder/src/features/ai-providers/api/public.ts` and registered in `routers/public.ts` / CLI / MCP catalog.
- [ ] `+ Thêm provider` modal connects any built-in provider or `OpenAI Compatible` connection without navigating away from `/settings/ai-providers`.
- [ ] `Tải & Import` loads live `/models`, allows search + select all + batch import into `WorkspaceAiModel` without overwriting custom capabilities.
- [ ] `+ Thủ công` adds/edits custom model specs (`contextWindow`, `maxOutputTokens`, `role`, `vision`, `tools`, `jsonMode`).
- [ ] `MultiModelAutocomplete` loads instantaneously from enabled `WorkspaceAiModel` rows and displays capability badges & provider filters.
- [ ] `pnpm --filter builder lint`, `check-comments.mjs --diff HEAD`, `pnpm --filter builder check-types`, and live visual QA pass with zero console errors.
