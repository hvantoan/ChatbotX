---
title: "Incremental RAG (L1 + L2) Style Learning & Inbox Copilot"
status: pending
priority: P1
mode: hard
created: 2026-12-26
tags: [ai-agent, rag, copilot, ai-draft, pgvector, multi-channel, zalo]
---

# Incremental RAG (L1 + L2) Style Learning & Inbox Copilot

## Overview

Xây dựng hệ thống **học phong cách tăng trưởng (L1 Stylometry + L2 Semantic Vector RAG)** theo **`inboxId`** (đa nền tảng — triển khai trước cho `zalo` / `zalo_personal`, mở rộng miễn phí sang Messenger, WhatsApp, Instagram, Telegram, TikTok, LINE, Webchat mà không viết code riêng theo kênh).

**Nguyên tắc cốt lõi:**
- **Tách biệt sự thật (L0) khỏi phong cách/bộ nhớ (L1/L2):** Giá, tồn kho, chính sách luôn đọc live từ `Product` / `AIFile`. Chat lịch sử & mẫu RAG chỉ học *cách nói, xưng hô, cách xử lý tình huống*.
- **Tái sử dụng hạ tầng sẵn có của inboxOS:**
  - `AIPauseSettings.defaultMode = 'paused'` theo `inboxId` → bật chế độ Copilot (0 migration bảng này).
  - `AIDraft` (`pending` / `used` / `edited` / `skipped`) + `aiDraftService.recordLatest` → hàng đợi duyệt & dữ liệu vàng tự học (0 bảng draft mới).
  - `composePausedDraft` (`apps/worker/src/integration/handlers/automated-response/ai-pause.ts:94`) → hook sinh nháp an toàn (tools disabled, fail-soft).
  - `sales-guard.ts` → chặn bịa giá & lộ từ `"bot"/"AI"`.
- **Chỉ thêm đúng 2 bảng mới (+ 1 index bổ sung trên `AIDraft`):** `AIStyleProfile` (L1 + L2 rules, versioned) và `AIMemoryEntry` (L2 Incremental RAG trên `pgvector(1536)` + HNSW với `embeddingProvider` + `embeddingModelId`, dedup & confidence weighting).
- **North Star Metric:** `Approval Rate = used / (used + edited)` theo từng `inboxId`.

## Architecture Diagram

```mermaid
flowchart LR
    subgraph SRC["Nguồn học tăng trưởng (theo inboxId)"]
        H["Message Hypertable\n(senderType='user', bounded createdAt)"]
        E["AIDraft 'edited'\n(weight 1.0)"]
        U["AIDraft 'used'\n(weight 0.85)"]
    end

    subgraph MEM["Bộ nhớ (2 bảng mới)"]
        L1[("AIStyleProfile\nL1 metrics + L2 rules\nversioned")]
        L2[("AIMemoryEntry\npgvector(1536) HNSW\nconfidence + hitCount")]
    end

    subgraph RT["Runtime (Copilot / Auto)"]
        IN["Inbound Message\n(bất kỳ inboxId nào)"] --> R["Retrieve top 3-5\n(inboxId -> fallback workspace)"]
        L2 --> R
        L1 --> C["Prompt Compiler\n(L0 Facts != L1/L2 Memory)"]
        R --> C
        KB[("L0: Product / KB live")] --> C
        C --> G["sales-guard 2 tầng"]
        G --> D["AIDraft (pending)"]
    end

    H -->|"Mask PII + filter"| DEDUP{"Cosine sim > 0.92?"}
    E -->|"Mask PII + priority"| DEDUP
    U -->|"+confidence"| L2
    DEDUP -- "Trùng" --> MERGE["Override bản cũ\n(edited thắng history)"]
    DEDUP -- "Mới" --> L2
    MERGE --> L2
    E -->|"Re-distill định kỳ"| L1
```

## Phases

| Phase | Name | Status |
| --- | --- | --- |
| 1 | [Database Schema, Repositories & Purge](./phase-01-database-schema-and-purge.md) | Pending |
| 2 | [AI Pipeline, PII Masking & Business Services](./phase-02-ai-pipeline-and-business-services.md) | Pending |
| 3 | [Worker Integration & Public oRPC API](./phase-03-worker-integration-and-public-api.md) | Pending |
| 4 | [Inbox Copilot & AI Style UI](./phase-04-inbox-and-ai-style-ui.md) | Pending |
| 5 | [Testing, Verification & Live QA](./phase-05-testing-red-team-and-qa.md) | Pending |

## Extension Trace (Next Variant: Messenger / WhatsApp)

- **Contract giữ nguyên:** `AIStyleProfile.inboxId`, `AIMemoryEntry.inboxId`, `AIPauseSettings.inboxId`, toàn bộ service/API/UI đều nhận `inboxId` (không có enum/branch riêng cho `zalo`).
- **Phần cần đổi khi mở sang kênh khác (VD: Messenger, WhatsApp):** **0 dòng code DB/Worker/API/UI.** Chỉ cần (1) bật `defaultMode = 'paused'` cho `inboxId` của kênh đó trong `/settings/ai-pause`, và (2) bấm `Quét lịch sử` tại tab `Phong cách kênh`.
- **Cách chứng minh:** Phase 5 chạy test fallback an toàn (kênh mới rỗng chỉ fallback sang mẫu workspace-global `inboxId IS NULL` do admin chủ động duyệt — KHÔNG bao giờ kéo dữ liệu từ inbox riêng tư khác như `zalo_personal` sang Messenger).

## Non-Goals (Chủ ý hoãn để tránh nợ kỹ thuật)

- Không build Burst Typing Delay / giả lập tốc độ gõ trong V1 (làm sau khi `Approval Rate >= 80%`).
- Không fine-tune / LoRA model riêng.
- Không thêm cột `replyMode` trên `AIPauseSettings` (dùng thẳng `defaultMode = 'paused'`).
- Không thêm menu mới trên `AppSidebar` (chỉ 3 điểm chạm: `Hộp thư`, tab thứ 5 trong `AI Agent`, link hướng dẫn trong `Cài đặt → Tạm dừng AI`).

## Red Team Review

### Session — 2026-12-26 (3-Persona Parallel Review)
**Reviewers:** Security Adversary (`22dd7485`), Assumption Destroyer (`187838fa`), Failure Mode Analyst (`73ce1dfc`)
**Findings (deduplicated):** 12 accepted, 0 rejected (all backed by exact `file:line` codebase evidence)
**Severity breakdown:** 7 Critical, 5 High (post-dedup)

| # | Finding | Severity | Disposition | Applied To |
| --- | --- | --- | --- | --- |
| 1 | `resolveModels({ kind: "embedding" })` does not exist; `vector(1536)` needs `embeddingProvider`/`embeddingModelId` + Gemini `outputDimensionality: 1536` | Critical | Accept | Phase 1, 2 |
| 2 | Circular dependency `@inboxos.io/ai ↔ @inboxos.io/business` (`packages/ai/package.json:20`) | Critical | Accept | Phase 2 |
| 3 | `evaluateSalesGuard` sends live handoffs; `generateAIReplyText` lacks `extraSystemPrompt`; `checkTier1Prices([])` rejects all prices | Critical | Accept | Phase 3 |
| 4 | `message/repository.ts` doesn't exist; `Message` is sharded & has no `inboxId` column | Critical | Accept | Phase 1, 2 |
| 5 | `approve-send` double-send race (`requirePending` is unlocked `SELECT`); route via `createOutgoingMessage` + `aiDraftResolution` | Critical | Accept | Phase 3, 5 |
| 6 | Indirect prompt injection & cross-customer PII bleed via trusted system `instructions` | Critical | Accept | Phase 2, 3, 5 |
| 7 | Missing `inboxId` ownership check, caller-supplied `inboxId` on `approve-send`, missing RBAC/`conversationMemberScope` | Critical | Accept | Phase 1, 3 |
| 8 | `senderType = 'user'` matches bot echoes (`senderId IS NULL`) → model collapse; require `senderId IS NOT NULL` | High | Accept | Phase 1, 2 |
| 9 | `regenerate` collides with `AIDraft` unique key & races with `approve-send` (add `replacePendingContent` + optimistic concurrency) | High | Accept | Phase 3, 5 |
| 10 | Missing `HEAVY_WORKSPACE_TABLES` entries, `AIDraft` queue index, `AIStyleProfile.createdById` index, 2 partial unique indexes, unenforced row cap | High | Accept | Phase 1, 2 |
| 11 | Unprioritized `aiStyleScanHistory` starves live replies & duplicates versions on retry; offload to `heavyQueue` + `scanRunId` | High | Accept | Phase 3 |
| 12 | Cross-inbox fallback leak (`inboxId IS NULL` only), `defaultReply` on paused turn, `withCache` null-skipping, concurrent dedup lock, shared post-resolution learn hook, `MOBILE_MEMBER_ROUTES` / `read_only` gates | High | Accept | Phase 2, 3, 4 |

### Whole-Plan Consistency Sweep
- `relations/index.ts` line citations corrected (`imports 6–8`, `spreads 239, 282, 325`).
- Sharded `Message` access standardized via `IMessageRepository` / `ShardedMessageRepository`.
- Embedding resolver standardized on `resolveEmbeddingModel(workspaceId)` + `resolveEmbeddingSimilarityThreshold`.
- Fallback scope standardized strictly to `inboxId = X OR inboxId IS NULL` (no sibling-inbox leakage).

## Dependencies & Safety Gates

- **Migration safety (`AGENTS.md`):** Phase 1 **CHỈ sinh & kiểm tra SQL migration** (`make:migration`), **PHẢI DỪNG xin xác nhận user trước khi chạy `db:migrate`**.
- **Database target:** Local PostgreSQL (`localhost:5432/chatbotx`). Không chạm DB remote.
- **Invariants áp dụng:** 2 (`relations/index.ts` import + spread), 7 (i18n `en.json` + `vi.json`), 9 (layer chain, không import `db` trong `apps/`), 15 (`withBlockedOwnerGuard`), 20 (pino logger), 21 (TanStack Query invalidation), 23 (agent-first public API + `cli-mcp-docs`), 24 (bounded workspace purge), 26 (comment policy — chỉ JSDoc tiếng Việt).
