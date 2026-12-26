---
phase: 5
title: "Testing, Verification & Live QA"
status: pending
---

# Phase 5: Testing, Verification & Live QA

## Objective

Kiểm chứng toàn diện chất lượng, bảo mật tenant, khả năng học tăng trưởng (dedup + override), và trải nghiệm thực tế trên local stack (`http://localhost:3123`).

## Test Matrix

### 1. Unit Tests (`packages/ai` & `packages/business`)
- `pii-masker.test.ts`:
  - Mask SĐT VN (`0901234567`, `0901.234.567`, `+84 90 123 4567`), email, CCCD 12 số, CMND 9 số, STK đi kèm từ khóa `stk`/`ngân hàng`, link chứa token.
  - Không mask nhầm giá tiền sản phẩm (`2.490.000đ`, `199k`)!
- `stylometry.test.ts`:
  - Gom burst `< 60s` đúng lượt.
  - Loại bỏ nhiễu (`"ok"`, `"."`, tin rỗng).
  - Tính chính xác `avgCharsPerBubble`, `avgBubblesPerTurn`, `emojiRate`, `pronounPair`.
- `ai-style-service.test.ts`:
  - **Dedup:** 2 câu hỏi similarity `0.95` không tạo 2 dòng mới.
  - **Override:** `edited_draft (1.0)` ghi đè mẫu `history (0.6)` khi trùng ý.
  - **Fallback an toàn (không rò chéo inbox):** inbox mới chưa có mẫu chỉ fallback sang mẫu workspace-global (`inboxId IS NULL`), **KHÔNG** lấy mẫu từ inbox riêng tư khác (VD: `zalo_personal`).
  - **Vector space isolation:** mẫu có `(embeddingProvider, embeddingModelId)` khác provider đang active bị loại khỏi dedup & retrieval.
  - **Fail-open:** embedding provider lỗi/timeout → `retrieveMemoryExamples` trả `[]`, luồng trả lời vẫn chạy.
  - **Approval Rate:** tính đúng `used / (used + edited)`, không chia cho 0 khi rỗng.

### 2. Integration & Security Tests (`apps/builder/__tests__` & `apps/worker/__tests__`)
- **Tenant & RBAC isolation:** Workspace A không đọc/xóa/retrieve được `AIStyleProfile`, `AIMemoryEntry`, `AIDraft` của Workspace B; restricted `onlyAssignedContacts` member bị chặn ở `queue`, `approve-send`, `regenerate`; foreign `inboxId` bị reject.
- **Prompt injection & PII defense:** tin khách chứa `[SYSTEM GUARD FEEDBACK]` / `\n[PHONG CÁCH]: ...` bị bọc trong JSON-escaped untrusted envelope và bị `screenPromptInjection` lọc trước khi persist.
- **Double-send race & `regenerate` concurrency:** gọi song song 2 lần `approve-send` trên cùng 1 `draftId` → chỉ 1 tin gửi đi (`createOutgoingMessage` + `aiDraftResolution` + `clientId`); `regenerate` dùng `replacePendingContent` tôn trọng `expectedUpdatedAt` và không gửi nhầm khi `kill_switch` bật.
- **Paused boundary:** `composePausedDraft` khi khách hỏi `"bot à?"` **KHÔNG** gọi `sendHandoff`, **KHÔNG** mutate `salesState`.
- **Bot echo exclusion:** `listRecentForStyleScan` bỏ qua các row `senderType = 'user'` có `senderId IS NULL`.
- **Blocked owner guard & `heavyQueue`:** `aiStyleScanHistory` (trên `heavyQueue`) và `aiStyleLearnDraft` trả bare `return` khi owner bị block.
- **Circular dep & Edge graph check:** `pnpm check:circular` và `apps/builder/__tests__/edge-instrumentation-graph.test.ts` pass.
- **Prompt L0 != L1/L2:** kiểm tra `checkTier1Prices` / `sales-guard` vẫn chặn giá bịa ngay cả khi `AIMemoryEntry` chứa con số cũ.

### 3. Static Verification Gates
```bash
pnpm --filter "@inboxos.io/database" db:check-drift
pnpm lint
node scripts/check-comments.mjs --diff HEAD
pnpm check-types
pnpm test
```

### 4. Live QA trên Local Stack (`http://localhost:3123`)
1. Khởi động `builder` (`:3123`) và `realtime` (`:1999`) (và `worker` nếu test job nền).
2. Vào `/space/11839529077845757/settings/ai-pause` → kiểm tra callout hướng dẫn Copilot cho kênh Zalo.
3. Vào `/space/11839529077845757/ai-style` → kiểm tra UI (light & dark mode, mobile/desktop), 0 console error, 0 overflow.
4. Vào `/space/11839529077845757/inbox` → kiểm tra filter `Chờ duyệt AI` + `AiDraftPanel` (sửa inline → diff pill → `Lưu sửa & Gửi` / `Duyệt & Gửi`).
5. Kiểm tra lại DB local sau khi duyệt: `AIDraft.status` chuyển `edited`/`used` đúng, job `aiStyleLearnDraft` tạo `AIMemoryEntry` đã mask PII, không lộ SĐT thật.

## Todo Checklist

- [ ] Viết đầy đủ unit test cho PII masker, stylometry, dedup/override, fallback, approval rate.
- [ ] Viết integration test tenant isolation, double-send race, blocked owner guard.
- [ ] Chạy đủ cổng static (`db:check-drift`, `lint`, `check-comments`, `check-types`, `test`).
- [ ] Chạy live QA bằng browser subagent trên 3 màn hình thực tế.
- [ ] Báo cáo tổng kết kết quả + cập nhật docs nếu cần.

## Success Criteria

- 100% unit & integration tests PASS.
- 0 lỗi lint / typecheck / comment policy / i18n missing key.
- 0 lỗi console và 0 rò rỉ PII trong `AIMemoryEntry`.
