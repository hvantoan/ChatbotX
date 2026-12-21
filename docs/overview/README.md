# Tài liệu tổng quan InboxOS

Bộ tài liệu này giúp kỹ sư mới, người vận hành và cộng tác viên AI hiểu nhanh **InboxOS** (repo `ChatbotX`) **được ghép từ những gì và các workflow chính chạy như thế nào**. Nội dung là tiếng Việt, ưu tiên sơ đồ và đường dẫn tới mã nguồn; các quy tắc chi tiết vẫn nằm ở tài liệu chuyên sâu hiện có của từng tính năng.

## Đọc gì trước?

1. **Hiểu hệ thống:** [Kiến trúc hệ thống](architecture.md) — các app, tầng dữ liệu, hàng đợi, sự kiện, xác thực và triển khai.
2. **Hiểu cách vận hành:** [Bản đồ workflow](workflows/README.md) — sơ đồ nối các luồng và bảng chọn tài liệu con.
3. **Đi theo một kịch bản:** bắt đầu với [Tiếp nhận tin nhắn](workflows/inbound-messages.md), rồi [Thực thi flow](workflows/flow-runtime.md), [AI trả lời](workflows/ai-replies.md), [Gửi ra và chiến dịch](workflows/outbound-campaigns.md).
4. **Tra cứu:** [Thuật ngữ](#thuật-ngữ) và [Tài liệu chuyên sâu](#tài-liệu-chuyên-sâu-theo-chủ-đề) bên dưới.

## InboxOS làm gì?

| Năng lực | Ý tưởng chính | Tài liệu chuyên sâu |
| --- | --- | --- |
| Đa kênh | Một workspace kết nối nhiều inbox thuộc nhiều kênh: WhatsApp, Messenger, Instagram, Threads, TikTok, Telegram, Zalo (OA và cá nhân), LINE, email, webchat, API. | [docs/zalo-personal.md](../zalo-personal.md), [docs/line.md](../line.md), [docs/whatsapp-conversation-routing.md](../whatsapp-conversation-routing.md), [docs/whatsapp-calling.md](../whatsapp-calling.md) |
| Hộp thư & hội thoại | Nhận, gửi, gán, theo dõi hội thoại; realtime cho UI; push notification cho mobile. | [docs/realtime.md](../realtime.md), [docs/push-notifications.md](../push-notifications.md) |
| Liên hệ & phân khúc | Contact, contact inbox, trường tuỳ chỉnh, tag, hoạt động, bộ lọc danh bạ. | [docs/contact-activity.md](../contact-activity.md), [docs/contact-scan.md](../contact-scan.md) |
| Flow builder | Tự động hoá dạng đồ thị node/step; nhánh điều kiện, chờ, action, gọi API, AI, thanh toán, pipeline. | [docs/flows.md](../flows.md) |
| AI agent | Trả lời tự động bằng AI, global router/decision profile, AI pause, handover cho người, sales persona, Master Agent. | [docs/ai-pause.md](../ai-pause.md), [docs/ai-agent-sales-profile.md](../ai-agent-sales-profile.md), [docs/ai-providers.md](../ai-providers.md), [docs/master-agent.md](../master-agent.md) |
| Trigger & webhook | Phản ứng với sự kiện nghiệp vụ; gọi webhook ra ngoài; nhận inbound webhook bằng URL token. | [docs/trigger-actions.md](../trigger-actions.md), [docs/inbound-webhooks.md](../inbound-webhooks.md) |
| Chiến dịch | Broadcast theo phân khúc, broadcast lặp lại, sequence theo lịch, auto-reply cho hội thoại chưa được trả lời. | [docs/broadcasts.md](../broadcasts.md), [docs/recurring-broadcasts.md](../recurring-broadcasts.md), [docs/auto-reply-unreplied.md](../auto-reply-unreplied.md) |
| Bình luận | Tự động reply/like/ẩn bình luận trên Facebook, Instagram, Threads, TikTok. | [docs/comment-automation.md](../comment-automation.md) |
| Thương mại | Sản phẩm, giỏ hàng, web shop, đơn hàng, thanh toán, đồng bộ Shopify/WooCommerce, giỏ hàng bỏ quên. | [docs/ecommerce.md](../ecommerce.md), [docs/shopify.md](../shopify.md), [docs/woocommerce.md](../woocommerce.md), [docs/product-messages.md](../product-messages.md) |
| CRM & chia sẻ | Pipelines kanban; Templates chia sẻ/ cài đặt giữa các workspace. | [docs/pipelines.md](../pipelines.md), [docs/templates.md](../templates.md) |
| Agent-first | Public API `/api/v1/*`, OpenAPI, CLI, MCP; mọi thao tác UI đều có bề mặt API. | [docs/developer/workspace-api-tokens.md](../developer/workspace-api-tokens.md), [docs/mcp-oauth.md](../mcp-oauth.md), [docs/developer/workspace-permission-guards.md](../developer/workspace-permission-guards.md) |
| Nền tảng & vận hành | Tenancy white-label, support access, quota/plan, xoá dữ liệu, release flow, scale hàng đợi. | [docs/tenancy.md](../tenancy.md), [docs/support-access.md](../support-access.md), [docs/resource-deletion-log.md](../resource-deletion-log.md), [docs/deploy/release-flow.md](../deploy/release-flow.md) |

## Thuật ngữ

| Thuật ngữ | Nghĩa trong InboxOS |
| --- | --- |
| **Workspace** | Phạm vi dữ liệu và thành viên của một khách hàng/tổ chức. Đây là ranh giới cô lập chính; mọi truy vấn mang `workspaceId`. |
| **Tenant** | Đơn vị white-label (reseller) ở trên workspace; `User`, `Workspace` và `CustomDomain` gắn tenant. Root tenant là nền tảng chính. |
| **Inbox** | Một tài khoản kênh đã kết nối trong workspace (một Page, số WhatsApp, bot Telegram…). Liên hệ thuộc inbox qua `ContactInbox`; hội thoại diễn ra trong inbox. |
| **Kênh (channel)** | Loại nền tảng nhắn tin (`whatsapp`, `messenger`, `zalo`, …). `ChannelType` nằm ở `packages/utils/src/channel.ts`. |
| **Integration** | Bản ghi cấu hình và xác thực của một tài khoản kênh hoặc nhà cung cấp; các bảng riêng theo kênh trỏ tới `Inbox`. Package trong `integrations/*` cài đặt giao thức với provider. |
| **Contact / ContactInbox** | Liên hệ trong workspace và danh tính của liên hệ trên một inbox (ví dụ PSID, số điện thoại, open id). Một liên hệ có thể có nhiều contact inbox. |
| **Conversation** | Cuộc hội thoại giữa liên hệ và inbox; mang trạng thái bot, gán thành viên, AI pause, thẻ, v.v. |
| **Flow** | Tự động hoá dạng đồ thị node/step; có bản nháp (draft) và bản đã publish bất biến. Mỗi lần chạy flow bắt đầu từ một flow version. |
| **Node / Step** | Node là khối trên canvas; step là hành động bên trong node (gửi tin, chờ, điều kiện, action, gọi API…). |
| **Trigger** | Quy tắc "khi sự kiện X xảy ra và điều kiện Y đúng thì làm hành động Z" (gửi flow, thêm sequence, gắn tag, đặt custom field, chuyển hội thoại…). Webhook ra ngoài là một cấu hình riêng, dùng chung sự kiện và điều kiện với trigger. |
| **Sequence** | Chuỗi tin gửi theo lịch cho từng liên hệ đã đăng ký; được lên lịch qua các bucket Redis. |
| **Broadcast** | Chiến dịch gửi tới một tập liên hệ theo bộ lọc/điều kiện; có thể chạy ngay, hẹn giờ hoặc lặp lại. |
| **AI agent / Global Router** | Cấu hình AI trả lời cho workspace; Global Router/decision profile chọn agent hoặc nhánh xử lý theo quyết định. |
| **AI pause / Handover** | Cơ chế tạm dừng AI cho hội thoại (con người đang xử lý) và bàn giao lại cho người; được phân giải theo thứ tự ưu tiên. |
| **Template** | Gói cấu hình (flow, trigger, AI, pipeline…) có thể chia sẻ/cài đặt sang workspace khác. |
| **Inbound webhook** | URL token `iwh_…` mà hệ thống ngoài POST JSON tới để tạo/tìm liên hệ và chạy hành động. Khác với webhook kênh ở `/integrations/*`. |
| **Pipeline** | Bảng kanban CRM trong workspace; liên hệ được đưa vào pipeline qua flow step hoặc API. |
| **Agent / thành viên** | Trong bộ tài liệu này, "agent" thường là AI agent hoặc coding agent; "thành viên" là người dùng workspace. |

## Bản đồ tài liệu

| Tài liệu | Nội dung |
| --- | --- |
| [architecture.md](architecture.md) | Thành phần runtime, bản đồ kho mã, đường vào hệ thống, hàng đợi/worker, dữ liệu/tenancy, sự kiện/realtime, xác thực, triển khai. |
| [workflows/README.md](workflows/README.md) | Sơ đồ tổng hợp các workflow và bảng chọn tài liệu. |
| [workflows/inbound-messages.md](workflows/inbound-messages.md) | Webhook kênh → lưu tin nhắn → định tuyến tự động hoá. |
| [workflows/flow-runtime.md](workflows/flow-runtime.md) | Vòng đời flow và vòng lặp thực thi node/step, wait/resume, lỗi. |
| [workflows/ai-replies.md](workflows/ai-replies.md) | Tự động trả lời bằng AI, pause, sales guard, handover, Master Agent. |
| [workflows/outbound-campaigns.md](workflows/outbound-campaigns.md) | Gửi tay, broadcast, sequence, push notification và ưu tiên gửi. |
| [workflows/triggers-and-webhooks.md](workflows/triggers-and-webhooks.md) | Trigger engine, sự kiện nghiệp vụ, datetime, webhook ra và inbound webhook. |
| [workflows/realtime.md](workflows/realtime.md) | Gateway realtime, stream, replay, presence và đẩy sự kiện cho UI. |
| [workflows/comment-automation.md](workflows/comment-automation.md) | Tự động hoá bình luận đa kênh. |
| [workflows/commerce-and-store.md](workflows/commerce-and-store.md) | Web shop, giỏ hàng, đơn hàng, thanh toán, đồng bộ cửa hàng. |

Bộ tài liệu này **không thay thế** các tài liệu sâu trong `docs/`. Nó chỉ là lớp điều hướng: mỗi trang workflow kết thúc bằng danh sách tài liệu chuyên sâu và mã nguồn tương ứng.

## Tài liệu chuyên sâu theo chủ đề

### Nền tảng & kỹ thuật

- [docs/tech-stack.md](../tech-stack.md)
- [docs/request-workflow.md](../request-workflow.md)
- [docs/scaling-messaging.md](../scaling-messaging.md) và [ADR 0004](../adr/0004-messaging-substrate-scaling-path.md)
- [docs/realtime.md](../realtime.md), [docs/websocket.md](../websocket.md)
- [docs/tenancy.md](../tenancy.md), [docs/support-access.md](../support-access.md), [docs/adr/0003-workspace-isolation-strategy.md](../adr/0003-workspace-isolation-strategy.md)
- [docs/developer/workspace-api-tokens.md](../developer/workspace-api-tokens.md), [docs/developer/workspace-permission-guards.md](../developer/workspace-permission-guards.md), [docs/mcp-oauth.md](../mcp-oauth.md)
- [docs/deploy/release-flow.md](../deploy/release-flow.md), [docs/licensing.md](../licensing.md)
- [docs/resource-deletion-log.md](../resource-deletion-log.md), [docs/account-deletion.md](../account-deletion.md)

### Flow, AI và tự động hoá

- [docs/flows.md](../flows.md)
- [docs/trigger-actions.md](../trigger-actions.md), [docs/bot-block-trigger-events.md](../bot-block-trigger-events.md)
- [docs/broadcasts.md](../broadcasts.md), [docs/recurring-broadcasts.md](../recurring-broadcasts.md), [docs/auto-reply-unreplied.md](../auto-reply-unreplied.md)
- [docs/ai-pause.md](../ai-pause.md), [docs/ai-providers.md](../ai-providers.md), [docs/ai-agent-sales-profile.md](../ai-agent-sales-profile.md), [docs/master-agent.md](../master-agent.md), [docs/openai-compatible.md](../openai-compatible.md)
- [docs/working-hours.md](../working-hours.md), [docs/contact-scan.md](../contact-scan.md), [docs/contact-activity.md](../contact-activity.md)
- [docs/comment-automation.md](../comment-automation.md), [docs/inbound-webhooks.md](../inbound-webhooks.md), [docs/whatsapp-conversation-routing.md](../whatsapp-conversation-routing.md)
- [docs/templates.md](../templates.md), [docs/templates-testing.md](../templates-testing.md), [docs/pipelines.md](../pipelines.md), [docs/leaderboard.md](../leaderboard.md)

### Kênh, thương mại và quảng cáo

- [docs/whatsapp-calling.md](../whatsapp-calling.md), [docs/whatsapp-calling-voip.md](../whatsapp-calling-voip.md), [docs/whatsapp-payment-requests.md](../whatsapp-payment-requests.md), [docs/whatsapp-flow-media-uploads.md](../whatsapp-flow-media-uploads.md)
- [docs/zalo-personal.md](../zalo-personal.md), [docs/line.md](../line.md), [docs/push-notifications.md](../push-notifications.md), [docs/multi-image-messaging.md](../multi-image-messaging.md)
- [docs/ecommerce.md](../ecommerce.md), [docs/shopify.md](../shopify.md), [docs/woocommerce.md](../woocommerce.md), [docs/product-messages.md](../product-messages.md)
- [docs/ads-conversion-tracking.md](../ads-conversion-tracking.md), [docs/google-ads-conversion-tracking.md](../google-ads-conversion-tracking.md), [docs/google-ads-conversion-options-admin-guide.md](../google-ads-conversion-options-admin-guide.md)

### Quy ước cho người đóng góp

- [AGENTS.md](../../AGENTS.md) — layout, lệnh, invariant, quy ước commit.
- [docs/agents/invariants.md](../agents/invariants.md) — giải thích đầy đủ từng invariant.
- [docs/developer/comment-policy.md](../developer/comment-policy.md), [docs/developer/codegraph.md](../developer/codegraph.md).
- [CONTRIBUTING.md](../../CONTRIBUTING.md), [SECURITY.md](../../SECURITY.md).

## Quy ước cập nhật bộ tài liệu

- **Nguồn sự thật:** mã nguồn, test và tài liệu chuyên sâu của từng feature. Khi thay đổi hành vi, cập nhật tài liệu sở hữu (thường là `docs/<feature>.md`), rồi chỉnh trang workflow tương ứng nếu luồng tổng thể thay đổi.
- **Không nhân bản chi tiết:** trang workflow chỉ giữ bức tranh luồng, điểm bàn giao, hàng đợi/worker, trạng thái và lỗi; quy tắc chi tiết dẫn về tài liệu chuyên sâu.
- **Kiểm tra trước khi commit:** mọi đường dẫn/link phải tồn tại; sơ đồ Mermaid phải render được; không đưa ngày tháng, số issue/PR hay nhãn phase vào tài liệu lâu dài.
- **Thêm workflow mới:** tạo `docs/overview/workflows/<ten-mot-luong>.md` theo khung ở [workflows/README.md](workflows/README.md), thêm vào bảng danh mục và sơ đồ tổng hợp, rồi link từ trang liên quan.
- **Không sửa mã sản phẩm khi chỉ làm tài liệu.**
