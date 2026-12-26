---
phase: 4
title: "Inbox Copilot & AI Style UI"
status: pending
---

# Phase 4: Inbox Copilot & AI Style UI

## Objective

Triển khai đúng **3 điểm chạm trên UI hiện tại của inboxOS** (khớp prototype đã duyệt ở `zalo-reply-copilot-prototype.html`), không thêm mục mới lên `AppSidebar`, tuân thủ `DESIGN.md` và i18n bắt buộc (`en.json` + `vi.json`).

## Context Links

- Approved prototype: [zalo-reply-copilot-prototype.html](file:///C:/Users/itvan/.gemini/antigravity/brain/f9d6f192-f25d-41cd-803b-0212643205d0/zalo-reply-copilot-prototype.html)
- Existing AI Hub tabs: [ai-hub-breadcrumb.tsx](file:///b:/hvantoan/ChatbotX/apps/builder/src/features/ai-hub/ai-hub-breadcrumb.tsx)
- Existing draft panel: [ai-draft-panel.tsx](file:///b:/hvantoan/ChatbotX/apps/builder/src/features/ai-pause/components/ai-draft-panel.tsx)
- Existing settings sidebar: [settings/tab.tsx](file:///b:/hvantoan/ChatbotX/apps/builder/src/app/space/[workspaceId]/(settings)/settings/tab.tsx)

## UI Touchpoints

### 1. Điểm chạm 1 — `Hộp thư` (`/space/[workspaceId]/inbox`)
- Thêm filter chip **`Chờ duyệt AI (N)`** (và tùy chọn lọc kênh theo `ComboboxField`/`Autocomplete` — rule `autocomplete-over-select.md`) trên danh sách hội thoại của Inbox.
- Nâng cấp **`AiDraftPanel`** (`apps/builder/src/features/ai-pause/components/ai-draft-panel.tsx`):
  - Giữ badge rõ ràng `Bản nháp AI` (theo `DESIGN.md` §1 nguyên tắc 3: AI minh bạch).
  - Textarea **sửa trực tiếp inline** ngay trong panel (không bắt phải copy xuống ô chat).
  - Khi nội dung khác bản AI gốc → tự hiện pill **`Đã sửa · sẽ học lại`** và đổi nút chính thành **`Lưu sửa & Gửi`**.
  - Nút **`↻ Sinh lại`**, **`Bỏ qua`**, **`Duyệt & Gửi`** (phím tắt `Ctrl+Enter`).
  - Gọi TanStack Query invalidation (Invariant 21) sau mọi thao tác duyệt/sửa/bỏ qua.
  - Note: Giữ tùy chọn `onUse` để tương thích ngược nếu nơi khác vẫn dùng chế độ chèn vào composer.

### 2. Điểm chạm 2 — `AI Agent` → tab `Phong cách kênh` (`/space/[workspaceId]/ai-style`)
- Thêm tab thứ 5 trong [ai-hub-breadcrumb.tsx](file:///b:/hvantoan/ChatbotX/apps/builder/src/features/ai-hub/ai-hub-breadcrumb.tsx): **`Phong cách kênh`** (`/space/[workspaceId]/ai-style`).
- Tạo feature module `apps/builder/src/features/ai-style/` theo đúng chuẩn `feature-scaffold`:
  - `schema/`, `api/`, `hooks/`, `components/`:
    - **`style-scan-card.tsx`**: chọn `inboxId` (bằng `ComboboxField`, hỗ trợ mọi kênh đã kết nối — ưu tiên chọn Zalo), chọn `30 / 60 / 90 ngày`, nút **`Quét lịch sử`**, trạng thái tiến độ polling.
    - **`style-metrics-cards.tsx`**: 4 KPI cards L1 (Độ dài TB/tin, Số bong bóng/lượt, Xưng hô, Emoji) + **Approval Rate (`used / (used + edited)`)**.
    - **`style-rules-editor.tsx`**: chỉnh tay L2 (`toneSummary`, `preferredPhrases`, `avoidPhrases`, `replyFlowRule`) + nút **Lưu phiên bản** & lịch sử version / Activate / Revert.
    - **`memory-entries-grid.tsx`**: lưới các cặp mẫu `AIMemoryEntry` (filter theo `source`: `edited_draft` / `used_draft` / `history`, badge `confidence`, `hitCount`, nút Xóa/Archive).

### 3. Điểm chạm 3 — `Cài đặt → Tạm dừng AI` (`/space/[workspaceId]/settings/ai-pause`)
- Thêm ghi chú ngắn / callout link trong màn hình `ai-pause` giải thích:
  *"Mẹo: Đặt chế độ mặc định **Tạm dừng** cho 1 kênh (VD: Zalo) để bật chế độ **Copilot (AI soạn nháp chờ duyệt trong Hộp thư)**."* kèm 2 link sang `/inbox` và `/ai-style`.
- **0 thay đổi schema** ở màn hình Settings.

### 4. i18n (`apps/builder/messages/en.json` & `vi.json`)
- Thêm đầy đủ namespace `aiStyle.*` và `aiPause.draft.*` mới (Invariant 7).
- Không để hardcoded text tiếng Việt hay tiếng Anh trong TSX.

## Todo Checklist

- [ ] Thêm tab thứ 5 trong `ai-hub-breadcrumb.tsx` (`Phong cách kênh`).
- [ ] Tạo route `apps/builder/src/app/space/[workspaceId]/(ai)/ai-style/page.tsx` (async Server Component).
- [ ] Xây dựng 4 component chính trong `apps/builder/src/features/ai-style/components/`.
- [ ] Thêm filter `Chờ duyệt AI` trong danh sách hội thoại của `Hộp thư`.
- [ ] Nâng cấp `AiDraftPanel` (inline edit, diff pill, `Sinh lại`, `Bỏ qua`, `Duyệt & Gửi`, `Ctrl+Enter`, invalidation).
- [ ] Thêm callout hướng dẫn Copilot trong `/settings/ai-pause`.
- [ ] Cập nhật `en.json` và `vi.json`, chạy `pnpm --filter builder i18n:check`.
- [ ] Tuân thủ `DESIGN.md` (viền thay bóng, emerald `primary`, không `shadow-*` trên card trong trang, hỗ trợ light & dark mode).

## Success Criteria

- `pnpm --filter builder lint` (`i18n:check`) pass.
- `node scripts/check-comments.mjs --diff HEAD` pass.
- `pnpm --filter builder check-types` pass.
- Dùng `ComboboxField`/`Autocomplete` cho mọi pick-one-from-a-list (không dùng `Select`).
- Mọi mutation gọi invalidator trước khi cập nhật/điều hướng (Invariant 21).
