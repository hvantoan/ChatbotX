---
phase: 1
title: "Database Schema, Repositories & Purge"
status: pending
---

# Phase 1: Database Schema, Repositories & Purge

## Objective

Thêm đúng **2 bảng mới** (`AIStyleProfile` và `AIMemoryEntry`) hỗ trợ học tăng trưởng L1 + L2 + Vector RAG theo `(workspaceId, inboxId)`, đăng ký relations, repository layer, workspace purge safety, và sinh SQL migration (KHÔNG tự động apply).

## Context Links

- Existing hypertable (no FK allowed): [message.ts](file:///b:/hvantoan/ChatbotX/packages/database/src/schema/message.ts)
- Existing pgvector pattern: [ai-embedding.ts](file:///b:/hvantoan/ChatbotX/packages/database/src/schema/ai-embedding.ts), [ai-conversation-embedding.ts](file:///b:/hvantoan/ChatbotX/packages/database/src/schema/ai-conversation-embedding.ts)
- Existing draft table (reused as-is): [ai-draft.ts](file:///b:/hvantoan/ChatbotX/packages/database/src/schema/ai-draft.ts)
- Existing relations registry: [relations/index.ts](file:///b:/hvantoan/ChatbotX/packages/database/src/relations/index.ts) (imports lines 6–8, spreads lines 239, 282, 325)
- Existing workspace purge heavy tables: `packages/database/src/repositories/workspace-purge/tables.ts:19-34`
- Existing sharded message repository: `packages/database/src/repositories/message/message-repository.ts` & `packages/database/src/sharding/message/repository/sharded-message-repository.ts`

## Schema Design

### 1. Partials: `packages/database/src/partials/ai-style.ts`
- `aiStyleProfileStatuses = z.enum(["draft", "active", "archived"])`
- `aiMemorySources = z.enum(["history", "used_draft", "edited_draft", "manual"])`
- `aiMemoryStatuses = z.enum(["active", "superseded", "archived"])`
- Zod schemas:
  - `aiStyleMetricsSchema` (L1): `{ avgCharsPerBubble, avgBubblesPerTurn, medianPauseMs, emojiRate, topEmojis: string[], usesPeriodAtEnd, pronounPair: { self: string; customer: string }, greetingPatterns: string[], closingPatterns: string[] }`
  - `aiStyleRulesSchema` (L2): `{ toneSummary, preferredPhrases: string[], avoidPhrases: string[], replyFlowRule }`
  - `aiStyleSourceStatsSchema`: `{ scannedConversations, scannedTurns, maskedPiiCount, rangeDays, senderIds: string[], lastScanAt }`
- Constants (tránh dựa vào Drizzle `.default()`): `AI_MEMORY_SOURCE_WEIGHTS = { edited_draft: 1.0, manual: 0.95, used_draft: 0.85, history: 0.6 }`, `AI_MEMORY_DEDUP_THRESHOLD = 0.92`.

### 2. Table: `packages/database/src/schema/ai-style-profile.ts` (`AIStyleProfile`)
- `...sharedColumns`
- `workspaceId`: `bigintAsString().notNull().references(() => workspaceModel.id, { onDelete: "cascade" })`
- `inboxId`: `bigintAsString().references(() => inboxModel.id, { onDelete: "cascade" })` (`NULL` = fallback toàn workspace)
- `version`: `integer().notNull()`
- `status`: `aiStyleProfileStatus().notNull()` (write explicitly on insert)
- `metrics`: `jsonb().$type<AiStyleMetrics>().notNull()`
- `rules`: `jsonb().$type<AiStyleRules>().notNull()`
- `sourceStats`: `jsonb().$type<AiStyleSourceStats>().notNull()`
- `scanRunId`: `text()` (idempotency chống retry tạo duplicate draft version)
- `createdById`: `bigintAsString().references(() => userModel.id, { onDelete: "set null" })`
- Indexes:
  - `index("AIStyleProfile_workspaceId_inboxId_status_idx").on(table.workspaceId, table.inboxId, table.status)`
  - 2 partial unique indexes (khớp convention `ai-pause-settings`, KHÔNG dùng `COALESCE`):
    - `uniqueIndex("AIStyleProfile_workspace_global_version_key").on(table.workspaceId, table.version).where(sql\`${table.inboxId} IS NULL\`)`
    - `uniqueIndex("AIStyleProfile_workspace_inbox_version_key").on(table.workspaceId, table.inboxId, table.version).where(sql\`${table.inboxId} IS NOT NULL\`)`
  - `uniqueIndex("AIStyleProfile_workspace_scanRunId_key").on(table.workspaceId, table.scanRunId).where(sql\`${table.scanRunId} IS NOT NULL\`)`
  - `index("AIStyleProfile_inboxId_idx").on(table.inboxId).where(sql\`${table.inboxId} IS NOT NULL\`)`
  - `index("AIStyleProfile_createdById_idx").on(table.createdById).where(sql\`${table.createdById} IS NOT NULL\`)`

### 3. Table: `packages/database/src/schema/ai-memory-entry.ts` (`AIMemoryEntry`)
- `...sharedColumns`
- `workspaceId`: `bigintAsString().notNull().references(() => workspaceModel.id, { onDelete: "cascade" })`
- `inboxId`: `bigintAsString().references(() => inboxModel.id, { onDelete: "cascade" })` (`NULL` = mẫu workspace-global do admin duyệt, fallback an toàn)
- `source`: `aiMemorySource().notNull()`
- `status`: `aiMemoryStatus().notNull()`
- `sourceRefId`: `bigintAsString()` (NO FK to `Message` or `AIDraft` — TimescaleDB / lifecycle decoupling)
- `tag`: `text()`
- `customerText`: `text().notNull()` (PII-masked)
- `replyBubbles`: `text().array().notNull()` (PII-masked)
- `embedding`: `vector("embedding", { dimensions: 1536 }).notNull()`
- `embeddingProvider`: `text().notNull()` (VD: `"openai" | "gemini" | "openaiCompatible"` — tránh trộn vector space)
- `embeddingModelId`: `text().notNull()` (VD: `"text-embedding-ada-002" | "gemini-embedding-001"`)
- `confidence`: `doublePrecision().notNull()`
- `hitCount`: `integer().notNull()` (write `0` explicitly on insert)
- `lastVerifiedAt`: `timestamp(timestampConfig)`
- Indexes:
  - `index("AIMemoryEntry_workspaceId_inboxId_status_idx").on(table.workspaceId, table.inboxId, table.status)`
  - `index("AIMemoryEntry_workspaceId_embed_status_idx").on(table.workspaceId, table.embeddingProvider, table.embeddingModelId, table.status)`
  - `index("AIMemoryEntry_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops"))`
  - `index("AIMemoryEntry_inboxId_idx").on(table.inboxId).where(sql\`${table.inboxId} IS NOT NULL\`)`
  - `uniqueIndex("AIMemoryEntry_workspaceId_source_sourceRefId_key").on(table.workspaceId, table.source, table.sourceRefId).where(sql\`${table.sourceRefId} IS NOT NULL\`)` (idempotency chống retry duplicate!)

### 4. Index bổ sung trên `AIDraft` (`packages/database/src/schema/ai-draft.ts`)
- Thêm `index("AIDraft_workspaceId_status_createdAt_idx").on(table.workspaceId, table.status, table.createdAt.desc(), table.id.desc())` phục vụ hàng đợi `Chờ duyệt AI (N)` và `getApprovalStatsByInbox` mà không scan toàn workspace.

## Files to Create / Modify

- **Create:** `packages/database/src/partials/ai-style.ts`
- **Create:** `packages/database/src/schema/ai-style-profile.ts`
- **Create:** `packages/database/src/schema/ai-memory-entry.ts`
- **Create:** `packages/database/src/relations/ai-style-profile.ts`
- **Create:** `packages/database/src/relations/ai-memory-entry.ts`
- **Create:** `packages/database/src/repositories/ai-style-profile/repository.ts` + `index.ts`
- **Create:** `packages/database/src/repositories/ai-memory-entry/repository.ts` + `index.ts`
- **Modify:** `packages/database/src/partials/index.ts` (export `ai-style`)
- **Modify:** `packages/database/src/schema/index.ts` (export 2 schemas)
- **Modify:** `packages/database/src/relations/index.ts` (import + spread cả 2 — Invariant 2)
- **Modify:** `packages/database/src/repositories/index.ts` (export 2 repos)
- **Modify:** `packages/database/src/repositories/ai-draft/repository.ts` (thêm `listByWorkspace`, `computeApprovalStats`, và `replacePendingContent` có optimistic concurrency `expectedUpdatedAt`)
- **Modify:** `packages/database/src/repositories/message/message-repository.ts` & `packages/database/src/sharding/message/repository/sharded-message-repository.ts` (KHÔNG có `message/repository.ts`! Thêm method `listRecentForStyleScan({ workspaceId, contactInboxIds, since, limit })` qua `IMessageRepository`, lọc bắt buộc `workspaceId`, `contactInboxId IN (...)`, `deletedAt IS NULL`, `sendError IS NULL`, `type = 'message'`, `createdAt >= since`)
- **Modify:** `packages/database/src/schema/ai-draft.ts` (thêm `AIDraft_workspaceId_status_createdAt_idx`)
- **Modify:** `packages/database/src/repositories/workspace-purge/tables.ts` (đăng ký `"AIMemoryEntry"` và `"AIStyleProfile"` vào `HEAVY_WORKSPACE_TABLES` trước `"Conversation"` / `"Inbox"` / `"Workspace"`).

## Todo Checklist

- [ ] Tạo partials + Zod schemas + source weight constants.
- [ ] Tạo 2 schema files (`AIStyleProfile`, `AIMemoryEntry`) với đầy đủ indexes & explicit insert fields (no reliance on `.default()`).
- [ ] Tạo & đăng ký 2 relations files trong `relations/index.ts` (import + spread).
- [ ] Viết `aiStyleProfileRepository` (findActiveWithFallback, createVersion, activateVersion).
- [ ] Viết `aiMemoryEntryRepository` (findNearestForDedup, upsertBySourceRef, retrieveRanked, incrementHit, archive, delete, listPaginated).
- [ ] Đăng ký `"AIMemoryEntry"` và `"AIStyleProfile"` vào `HEAVY_WORKSPACE_TABLES` (`packages/database/src/repositories/workspace-purge/tables.ts`).
- [ ] Thêm `AIDraft_workspaceId_status_createdAt_idx` vào `schema/ai-draft.ts`.
- [ ] Mở rộng `aiDraftRepository` (`listByWorkspace`, `getApprovalStatsByInbox`, `replacePendingContent`).
- [ ] Mở rộng `IMessageRepository` (`message-repository.ts`) + `ShardedMessageRepository` (`listRecentForStyleScan` theo `contactInboxIds`, `workspaceId`, `deletedAt IS NULL`, `sendError IS NULL`, `type = 'message'`, `createdAt >= since`).
- [ ] Chạy `pnpm --filter "@inboxos.io/database" make:migration add_ai_style_and_memory`.
- [ ] Inspect SQL migration file (đảm bảo `vector(1536)` + HNSW index + partial unique index đúng cú pháp Postgres).
- [ ] **GATE: DỪNG xin xác nhận user trước khi chạy `db:migrate` trên local Postgres.**

## Success Criteria

- `pnpm --filter "@inboxos.io/database" db:check-drift` pass sau khi migrate.
- Mọi query cosine similarity và lookup đều bắt buộc lọc `workspaceId` và `(embeddingProvider, embeddingModelId)`.
- `AIMemoryEntry` và `AIStyleProfile` đều nằm trong `HEAVY_WORKSPACE_TABLES` (`packages/database/src/repositories/workspace-purge/tables.ts`).
- `AIMemoryEntry` chống trùng khi job retry nhờ partial unique index `(workspaceId, source, sourceRefId)`, và `AIStyleProfile` dùng 2 partial unique index (`IS NULL` / `IS NOT NULL`) + `scanRunId`.
- `AIDraft` có index `(workspaceId, status, createdAt DESC, id DESC)` cho hàng đợi workspace.
- Không thêm bất kỳ FK nào sang `Message` hypertable.

## Risks & Mitigations

- **TimescaleDB full scan:** `listRecentForStyleScan` bắt buộc truyền `since: Date` (tối đa 90 ngày) và `limit <= 2000` tin nhắn.
- **Postgres NULL unique constraint trap:** Dùng 2 partial unique index tách biệt `inboxId IS NULL` và `inboxId IS NOT NULL` trên `AIStyleProfile`.
- **HNSW recall / RAM:** `vector(1536)` khớp `AIEmbedding` hiện có; mỗi workspace giới hạn mặc định 500 active entries/inbox để bộ nhớ luôn nhỏ và nhanh.
