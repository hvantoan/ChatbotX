# Interview — Tạm dừng AI agent tự động trả lời

Ngày: 2026-11-28 · Trạng thái: yêu cầu đã chốt, chưa lập plan

## Mục tiêu

Tắt AI agent trả lời tin nhắn cho đến khi bật lại — để đợi AI ổn định rồi mới cho tham gia. Trong lúc dừng, AI vẫn "quan sát": soạn nháp, đọc câu trả lời của nhân viên và học phong cách mỗi ngày.

## Hiện trạng (đã kiểm tra trong code)

- `Conversation.botEnabled` + `botResumeAt` (`packages/database/src/schema/conversation.ts:26`) — tắt **toàn bộ** tự động (flow, keyword, default reply, AI). `ensureActive` tự bật lại kiểu lazy khi quá `botResumeAt`, nhưng chưa có chỗ nào set `botResumeAt` khác null.
- Tắt thủ công theo hội thoại: `disableBotAction`, live chat toggle, flow step `disableBot`, AI handover `pauseBotWaitingForStaff`.
- AI reply: `apps/worker/src/integration/handlers/automated-response/index.ts` — gate `botEnabled`, rồi `aiAgentService.findDefault(workspaceId)`; không có agent → default reply flow.
- Chưa có cơ chế học từ câu trả lời của nhân viên. Profile bán hàng chỉ dạy qua chat, có version history Propose → Apply → Revert (`docs/ai-agent-sales-profile.md`).

## Quyết định đã chốt

| # | Chủ đề | Quyết định |
|---|--------|-----------|
| 1 | Đối tượng bị tắt | **Chỉ AI agent.** Flow, keyword, default reply vẫn chạy. Tách biệt với `botEnabled` |
| 2 | Chế độ tắt | Cả 5: tắt vô thời hạn, tắt có thời hạn, tự tắt khi NV trả lời, kill switch, theo lịch |
| 3 | Phạm vi cấu hình | Mặc định cấp workspace, kênh (inbox) được ghi đè |
| 4 | Bật lại khi hết hạn | Worker job bật **đúng giờ** (phát event/analytics đúng thời điểm), không lazy |
| 5 | Khi AI đang dừng | AI **soạn nháp gợi ý** — không gửi; NV duyệt/sửa/gửi |
| 6 | Tạo nháp | **Tự động mỗi tin khách** (tốn quota AI như reply thật) |
| 7 | Tự tắt khi NV trả lời | Tính cả tin từ inbox InboxOS **và** từ app gốc (echo Messenger/Zalo OA/WhatsApp Business app) |
| 8 | Thời hạn auto-pause | X phút từ tin NV cuối (cấu hình được), mỗi tin NV mới gia hạn lại |
| 9 | Lịch | Tái dùng **Working Hours** có sẵn (`docs/working-hours.md`) |
| 10 | Ưu tiên khi xung đột | **Kill switch luôn thắng**: kill switch > lịch > hội thoại |
| 11 | Học phong cách | Job hàng ngày đọc câu trả lời NV → tạo **đề xuất** cập nhật profile; admin Apply/Revert qua version history có sẵn |
| 12 | Giai đoạn | GĐ1: các chế độ tạm dừng + nháp. GĐ2: học hàng ngày + duyệt đề xuất |

## Ràng buộc từ repo

- Public API trước UI (invariant 23), rồi cập nhật CLI/MCP (skill `cli-mcp-docs`).
- Cột/bảng mới → migration; không tự chạy `db:migrate`, chờ duyệt.
- Chuỗi gọi `action | API → service → repository → DB`; worker workspace-scoped dùng `withBlockedOwnerGuard`.
- Bảng mới gắn workspace → kiểm tra purge (skill `workspace-purge`); thuộc AI agent → kiểm tra template (skill `template-integration`).
- RAG/embedding thay đổi → agent `rag-eval`.

## Câu hỏi còn mở (chốt ở bước plan)

1. Giá trị mặc định X phút cho auto-pause (đề xuất 30)?
2. "Theo lịch": AI dừng **trong** giờ làm việc (có người trực) hay **ngoài** giờ? Hay cấu hình được cả hai chiều?
3. Nháp lưu ở đâu: cột trên `Message` hay bảng riêng (cần để so sánh nháp và câu trả lời thật cho GĐ2)?
4. Khi NV gửi một tin không dựa trên nháp, nháp cũ có bị hủy không?
5. Kill switch có cần thông báo/banner trong inbox không, và ai có quyền bật/tắt (owner/admin)?
6. GĐ2: giờ chạy job hàng ngày, số hội thoại tối thiểu để tạo đề xuất, có loại câu trả lời của một số NV ra không?
