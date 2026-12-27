---
phase: 3
title: "Worker Integration & Public oRPC API"
status: pending
---

# Phase 3: Worker Integration & Public oRPC API

## Objective

Kết nối pipeline L1 + L2 + RAG vào BullMQ worker (scan nền an toàn + runtime prompt injection) và xuất đầy đủ **public oRPC API** (Agent-first, Invariant 23) trước khi dựng UI.

## Context Links

- Worker paused draft hook: [ai-pause.ts](file:///b:/hvantoan/ChatbotX/apps/worker/src/integration/handlers/automated-response/ai-pause.ts) (lines 94–200)
- Worker reply & `compileSalesPrompt`: [replies.ts](file:///b:/hvantoan/ChatbotX/apps/worker/src/integration/handlers/automated-response/replies.ts) (lines 26, 751, 1204–1284)
- Existing queue registry: `packages/worker-config/src/lib/types.ts`
- Existing draft public API: [ai-pause/api/public.ts](file:///b:/hvantoan/ChatbotX/apps/builder/src/features/ai-pause/api/public.ts) (lines 294, 316, 336)

## Components to Create / Modify

### 1. BullMQ Job (`packages/worker-config` + `apps/worker`)
- **Định tuyến queue đúng tải:**
  - `aiStyleScanHistory` (tới 2.000 tin + LLM distill + 60 embedding) → đưa vào **`heavyQueue`** (giống `processAIFile` tại `apps/worker/src/ai-agent/worker.ts:86-107`) để **KHÔNG làm đói (starve)** luồng trả lời khách realtime!
  - `aiStyleLearnDraft` (1 embedding + upsert nhẹ) → enqueue priority thấp (`> AI_FILE_EMBEDDING_PRIORITY`) với **deterministic `jobId: ai-style-learn-${draftId}`**.
  - Đăng ký cả 2 payload vào `resolveWorkspaceId` để `isBlockedWorkspace` + `withBlockedOwnerGuard` (Invariant 15) hoạt động đúng.
- Handler `apps/worker/src/ai-style/scan-history.ts`:
  - Bọc `withBlockedOwnerGuard` + **`distributedLock.runExclusive`** (chặn scan trùng theo inbox + cooldown theo workspace).
  - Truyền `scanRunId` ổn định từ job payload để retry không tạo duplicate draft version.
  - Validate `senderIds` thuộc `workspaceId`, giới hạn cứng `rangeDays: 1..90`, `maxTurns`.
- Handler `apps/worker/src/ai-style/learn-draft.ts`:
  - Bọc `withBlockedOwnerGuard`.
  - Gọi orchestrator `@inboxos.io/ai/server/style-learning` → `learnFromDraftResolution`.
  - **Enqueued từ shared post-resolution hook** (mọi đường chuyển draft sang `used`/`edited` — cả `approve-send`, `createOutgoingMessage` với `aiDraftResolution`, lẫn `markDraft`!) để học không bị sót.

### 2. Runtime Prompt Injection & Paused Safety (`apps/worker/src/integration/handlers/automated-response/`)
- **Mở rộng `GenerateAIReplyProps` (`replies.ts:499-520`)** thêm field tùy chọn `extraSystemPrompt?: string` và `untrustedReferenceMessages?: ModelMessage[]`.
  - Trusted L1/L2 rules đưa vào `extraSystemPrompt` (trước `buildGenerateOnlyGuardedSystemPrompt`).
  - Retrieved `AIMemoryEntry` rows đưa vào `untrustedReferenceMessages` (JSON-escaped envelope dưới `role: "user"` — chống indirect prompt injection!).
- **TUYỆT ĐỐI KHÔNG gọi `evaluateSalesGuard` trong `composePausedDraft`** (vì `evaluateSalesGuard` gọi `sendHandoff`, `handoffExecutorService.execute`, `updateSalesState`, và emit `hasResponse: true` — vi phạm hợp đồng *"store it, and never send it"* tại `ai-pause.ts:82-92`!).
  - Trong `composePausedDraft`, chỉ gọi **pure helpers**: `containsBotSelfDisclosure(text)` (luôn an toàn) và `checkTier1Prices` **chỉ khi `salesProducts.length > 0`** (nếu không có product catalog thì bỏ qua check giá để tránh từ chối sai mọi con số). Vi phạm → log & cảnh báo/rewrite side-effect-free, không bao giờ tự gửi handoff!
- Ghi chú rõ / gate **`triggerDefaultReplyForPausedTurn()`** (`automated-response/index.ts:384-388`) khi workspace/inbox có `aiStyleProfile` active ở chế độ Copilot (tránh khách nhận đồng thời flow trả lời mặc định trong khi trợ lý đang chờ duyệt bản nháp AI).

### 3. Public oRPC API (Invariant 23 — Agent-first)
- **RBAC & Auth Gates bắt buộc:**
  - Private `/ai-style/*` bắt buộc `assertWorkspaceAdmin`.
  - Private `/ai-drafts/*` (`queue`, `approve-send`, `regenerate`) bắt buộc `assertConversationReplyAccess` / `conversationMemberScope` (`ai-pause/lib/permissions.ts:31-78`).
  - Giữ `/ai-style/*` **ngoài** `MOBILE_MEMBER_ROUTES` (`member-route-allowlist.ts:20-72`); tôn trọng `read_only` token & trial-expired mutation gates (`authorize-workspace-access.ts:83-116`).
- **Tạo `apps/builder/src/features/ai-style/api/public.ts`** + `schema/public.ts` + `index.ts` (giữ Node-only imports ngoài Edge graph — Invariant 25!):
  | Method | Path | Scope | Summary |
  | --- | --- | --- | --- |
  | `GET` | `/v1/ai-style/profiles` | `settings` | List profiles & active version by `inboxId` |
  | `POST` | `/v1/ai-style/scan` | `settings` | Trigger async `heavyQueue` scan job (`rangeDays: 1..90`, validates `inboxId` & `senderIds`) |
  | `PUT` | `/v1/ai-style/profiles/{id}` | `settings` | Edit L2 rules (creates new version) |
  | `POST` | `/v1/ai-style/profiles/{id}/activate` | `settings` | Activate / revert profile version |
  | `GET` | `/v1/ai-style/memories` | `settings` | List `AIMemoryEntry` (paginated, filter `inboxId`, `source`, `status`) |
  | `DELETE` | `/v1/ai-style/memories/{id}` | `settings` | Archive/delete bad memory entry |
  | `GET` | `/v1/ai-style/stats` | `settings` | Approval rate & memory stats per `inboxId` |
- **Mở rộng `apps/builder/src/features/ai-pause/api/public.ts`** (giữ tương thích ngược 100%):
  - `GET /v1/ai-drafts/queue`: list pending/edited/used/skipped drafts toàn workspace (filter `status`, `inboxId`, `channelType`, cursor pagination, member-scoped).
  - `POST /v1/ai-drafts/{draftId}/approve-send`:
    - Input `{ text, expectedUpdatedAt, clientId? }` (**KHÔNG nhận `inboxId` từ client** — derive từ `draft → conversation → contactInbox`!).
    - **KHÔNG dựa vào `requirePending` để chống race!** Route thẳng qua **`createOutgoingMessage(..., { aiDraftResolution: { draftId, status }, clientId })`** (tái sử dụng handshake hiện có tại `create-outgoing.ts:444-491, 568-590`) + distributed lock / optimistic check `expectedUpdatedAt` để đảm bảo 2 request song song chỉ gửi **đúng 1 tin duy nhất**.
    - So sánh `text.trim()` với snapshot client đã xem (chống `regenerate` chen ngang làm ghi sai `edited` thay vì `used`).
  - `POST /v1/ai-drafts/{draftId}/regenerate`:
    - Check `kill_switch`, `isBotMessageQuotaReached(workspaceId)`, và per-draft cooldown (rate limit chống denial-of-wallet).
    - Gọi `aiDraftRepository.replacePendingContent({ workspaceId, draftId, content, expectedUpdatedAt })` dưới `pg_advisory_xact_lock('ai-draft-turns:...')` (KHÔNG gọi `recordLatest`, vì unique index `(workspaceId, conversationId, triggerMessageId)` trả `already_exists`!).
- Chạy skill **`cli-mcp-docs`** để rà soát va chạm tên lệnh CLI và đồng bộ docs OpenAPI/MCP.

## Todo Checklist

- [ ] Đăng ký job types `aiStyleScanHistory` (trên `heavyQueue`) và `aiStyleLearnDraft` (low priority, deterministic `jobId`) trong `packages/worker-config` + `resolveWorkspaceId`.
- [ ] Implement 2 worker handlers bọc `withBlockedOwnerGuard` + `distributedLock.runExclusive` + `scanRunId`.
- [ ] Mở rộng `GenerateAIReplyProps` (`extraSystemPrompt`, `untrustedReferenceMessages`) và tích hợp vào `composePausedDraft` và `replies.ts` (giữ fail-open).
- [ ] Chỉ gọi pure `containsBotSelfDisclosure` + `checkTier1Prices` (khi `salesProducts.length > 0`) trong `composePausedDraft` — KHÔNG gọi `evaluateSalesGuard`.
- [ ] Gate hoặc document `triggerDefaultReplyForPausedTurn()` khi inbox bật Copilot.
- [ ] Tạo `features/ai-style/api/public.ts` + `private.ts` (`assertWorkspaceAdmin`, ngoài `MOBILE_MEMBER_ROUTES`) và đăng ký router.
- [ ] Mở rộng `features/ai-pause/api/public.ts` + `private.ts` với `queue` (member-scoped), `approve-send` (qua `createOutgoingMessage` + `aiDraftResolution`, bỏ `inboxId` khỏi input), `regenerate` (`replacePendingContent` + quota/kill-switch/cooldown).
- [ ] Enqueue `aiStyleLearnDraft` từ shared post-resolution path (không chỉ `approve-send`).
- [ ] Chạy `cli-mcp-docs` kiểm tra CLI/MCP surface.

## Success Criteria

- Edge instrumentation test (`apps/builder/__tests__/edge-instrumentation-graph.test.ts`) và `pnpm check:circular` vẫn PASS.
- Double-click `approve-send` chỉ gửi **1 tin duy nhất** (qua `createOutgoingMessage` + `aiDraftResolution` + `clientId`).
- `aiStyleLearnDraft` chạy bất đồng bộ sau gửi từ mọi đường resolve (`approve-send`, `aiDraftResolution`, `markDraft`).
- Tất cả endpoint công khai có `.route()`, zod input/output, `.errors()`, `workspaceId` từ auth context, và kiểm tra `inboxId` ownership + RBAC.
