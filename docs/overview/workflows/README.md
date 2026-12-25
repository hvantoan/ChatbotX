# Bản đồ workflow

Trang này nối các workflow runtime của InboxOS thành một bức tranh. Mỗi tài liệu con mô tả một luồng từ đầu đến cuối, kèm sơ đồ Mermaid, thành phần tham gia, hàng đợi/worker, dữ liệu và các nhánh lỗi.

Nếu mới bắt đầu, đọc theo thứ tự: kiến trúc → [tiếp nhận tin nhắn](inbound-messages.md) → [thực thi flow](flow-runtime.md) → [AI trả lời](ai-replies.md) → [gửi ra và chiến dịch](outbound-campaigns.md) → [trigger và webhook](triggers-and-webhooks.md) → [realtime](realtime.md) → [bình luận](comment-automation.md) → [thương mại](commerce-and-store.md).

## Sơ đồ tổng hợp

```mermaid
flowchart LR
  CH["Webhook kênh"] --> IN["Tiếp nhận tin nhắn<br/>inbound-messages.md"]
  CH --> CM["Tự động hoá bình luận<br/>comment-automation.md"]
  EXT["Hệ thống ngoài<br/>inbound webhook"] --> TR["Trigger & webhook<br/>triggers-and-webhooks.md"]
  STORE["Web shop / đồng bộ cửa hàng<br/>commerce-and-store.md"] -->|"đơn hàng, giỏ hàng"| TR

  IN -->|"keyword, decision, AI"| AI["AI trả lời<br/>ai-replies.md"]
  IN -->|"postback, quick reply, flow chờ"| FL["Thực thi flow<br/>flow-runtime.md"]
  CM -->|"reply / DM"| AI
  CM -->|"flow reply"| FL
  TR -->|"start flow / sequence"| FL

  AI --> OUT["Gửi ra & chiến dịch<br/>outbound-campaigns.md"]
  FL --> OUT
  STORE -->|"thông báo đơn"| OUT
  OUT -->|"tin nhắn, trạng thái"| RT["Realtime<br/>realtime.md"]
  IN --> RT
  CM --> RT
```

## Danh mục

| Workflow | Kích hoạt | Kết quả chính | Worker / queue chính | Tài liệu |
| --- | --- | --- | --- | --- |
| Tiếp nhận tin nhắn | Webhook của kênh gửi tin nhắn, postback, quick reply, phản ứng | Lưu liên hệ/hội thoại/tin nhắn; định tuyến vào challenge, automated response, handoff hoặc story automation | `integration`; echo/trạng thái sang `low` | [inbound-messages.md](inbound-messages.md) |
| Thực thi flow | Trigger/automation/postback/broadcast/sequence khởi chạy flow | Chạy từng node/step, gửi tin, chờ, rẽ nhánh, gọi API/action | `integration`, `chat`, `heavy` | [flow-runtime.md](flow-runtime.md) |
| AI trả lời | Tin nhắn vào cần phản hồi; sweep auto-reply; comment/story AI | Chọn agent/router, sinh câu trả lời, kiểm tra pause/sales guard, gửi hoặc bàn giao cho người | `aiAgent`, `chat` | [ai-replies.md](ai-replies.md) |
| Gửi ra và chiến dịch | Agent gửi tay; broadcast; sequence; thông báo | Gửi tin qua kênh, ghi trạng thái, áp dụng giới hạn/quota/retry | `chat`, `integration`, `schedule`, `sequenceScheduler`, `notification` | [outbound-campaigns.md](outbound-campaigns.md) |
| Trigger và webhook | Sự kiện nghiệp vụ; lịch/datetime; inbound webhook; webhook ra | Chạy hành động trigger (flow, sequence, tag, custom field, pipeline…); gọi webhook ngoài theo cấu hình riêng | `trigger`, `webhook`, `default` | [triggers-and-webhooks.md](triggers-and-webhooks.md) |
| Realtime | Mọi thay đổi trạng thái mà UI cần thấy ngay | Đẩy sự kiện tới tab builder/khách webchat; replay khi reconnect | `apps/realtime` + Redis Streams `rt:{shard}` | [realtime.md](realtime.md) |
| Tự động hoá bình luận | Webhook bình luận của Messenger, Instagram, Threads, TikTok | Reply công khai/tin nhắn riêng, chạy flow/AI, ẩn/like, moderation, thống kê | `integration`, `aiAgent`, `chat`, `low` | [comment-automation.md](comment-automation.md) |
| Thương mại và cửa hàng | Khách xem sản phẩm, thêm giỏ, checkout, thanh toán, đồng bộ đơn | Tạo/cập nhật đơn, thanh toán, trạng thái, sự kiện trigger, đồng bộ Shopify/WooCommerce | `default`, `integration`, `chat`, `notification`, `schedule` | [commerce-and-store.md](commerce-and-store.md) |

## Cách đọc một trang workflow

Mỗi trang con dùng cùng một khung:

- **Tóm tắt** — mục tiêu và phạm vi.
- **Thành phần tham gia** — các app/package/worker liên quan, kèm nguồn.
- **Luồng chính** — sơ đồ và các bước theo thứ tự.
- **Nhánh, lỗi và idempotency** — điều kiện rẽ nhánh, retry, chống trùng, trường hợp bỏ qua.
- **Dữ liệu và trạng thái** — bảng, khóa Redis, trạng thái quan trọng.
- **Ghi chú vận hành** — cấu hình, giới hạn, quan sát.
- **Nguồn và tài liệu liên quan** — tài liệu chuyên sâu và mã nguồn để tra tiếp.

Các trang này là **bản đồ**: quy tắc chi tiết luôn nằm trong tài liệu chuyên sâu của từng tính năng (được dẫn ở cuối mỗi trang) và trong mã nguồn. Khi tài liệu và mã nguồn lệch nhau, mã nguồn và test hiện hành thắng; hãy sửa tài liệu.

Các sơ đồ dùng cú pháp **Mermaid v11**; GitHub, VS Code (với extension Mermaid) và các trình xem Markdown hỗ trợ Mermaid hiển thị trực tiếp. Toàn bộ sơ đồ đã được render kiểm tra bằng Mermaid CLI.

Xem [Kiến trúc hệ thống](../architecture.md) để hiểu các app, tầng dữ liệu và cơ chế hàng đợi/sự kiện trước khi đi vào workflow cụ thể.
