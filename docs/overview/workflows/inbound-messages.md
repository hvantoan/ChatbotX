# Tiếp nhận tin nhắn vào

Tài liệu này mô tả đường đi của một tin nhắn khách hàng từ webhook của kênh nhắn tin (hoặc cổng webchat) đến khi được lưu vào cơ sở dữ liệu và định tuyến vào các nhánh tự động hoá. Đây là trang gateway: quy tắc chi tiết của từng bước nằm trong các tài liệu chuyên sâu và mã nguồn được dẫn ở cuối trang.

## Tóm tắt

- **Kích hoạt:** một kênh nhắn tin gửi webhook (tin nhắn mới, postback, quick reply, phản ứng, trạng thái giao nhận, đánh dấu đã đọc) hoặc khách gửi tin qua webchat. Route của builder xác thực yêu cầu theo credential và kênh, rồi xếp job vào BullMQ.
- **Xử lý:** worker `integration` (echo/trạng thái/đã đọc đi qua worker `low`) phân tích payload theo kênh, tìm hoặc tạo `Contact`, `ContactInbox`, `Conversation`, lưu `Message` cùng `Attachment`, rồi mới chạy tự động hoá.
- **Định tuyến:** sau khi lưu, tin nhắn có thể vào pending challenge, automated response (keyword, smart delay), handoff reentry, story automation, hoặc chỉ được tính là fallback analytics.
- **Bàn giao:** flow runtime, AI agent, realtime, event bus, notification và trigger đều nhận đầu vào từ các job/sự kiện phát ra ở bước lưu và định tuyến.
- **Nguyên tắc:** lưu trước, tự động hoá sau; mỗi tin nhắn chỉ sinh tự động hoá một lần; các job có thể chạy lại đều idempotent theo `sourceId`, job id hoặc khóa dedupe.

Không thuộc phạm vi tài liệu này:

- **Inbound Webhook** do người dùng tự cấu hình (`POST /api/hooks/{token}`): đây là đường vào riêng cho hệ thống ngoài, không phải webhook kênh; xem [docs/inbound-webhooks.md](../../inbound-webhooks.md).
- [Tự động hoá bình luận](comment-automation.md) (job `incomingComment`, `updateIncomingComment`, `deleteIncomingComment`), dù cùng nhận từ webhook kênh và cùng dùng một phần hạ tầng lưu trữ.
- Sinh câu trả lời AI, vòng lặp và các node của flow, chi tiết gateway realtime và đường gửi tin ra. Các trang này chỉ được dẫn tới tại điểm bàn giao.

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Builder — route webhook | Nhận `GET`/`POST` tại `/integrations/...`, chọn credential/tenant/kênh, gọi handler của integration và trả lỗi HTTP cho provider | `apps/builder/src/app/integrations/[...integration]/route.ts`, `webhook.ts` |
| Integration package | Ở builder: xác thực chữ ký/verify token, tách sự kiện và xếp job. Ở worker: parse payload thành `IncomingMessage`, `IncomingContact`, postback/quick reply, media | `integrations/*/src/handlers/webhook.ts`, `integrations/*/src/handlers/message/` |
| Route-scoped queue | Kiểm tra quyền sở hữu inbox với webhook theo credential, gắn `continuesFlow` cho status, chọn queue `low` hay `integration` | `apps/builder/src/lib/provider-account-route-scope.ts`, `packages/worker-config/src/queues/integration/index.ts` |
| Worker `integration` | Tiêu thụ job `incomingMessage`, `incomingMessageEcho`, `messageStatus`, `messageReaction`, postback/quick reply, challenge, flow steps | `apps/worker/src/integration/worker.ts` |
| Worker `low` | Tiêu thụ echo, trạng thái giao nhận, đánh dấu đã đọc để không chặn phản hồi khách hàng | `apps/worker/src/low/worker.ts` |
| Worker `aiAgent` | Nhận automated response, handoff reentry, story reply/mention automation | `apps/worker/src/ai-agent/worker.ts` |
| Flow runtime | Chạy node/step của flow trong các job `sendFlow`, `runFlowPostback`, `runFlowQuickReply`, `runChallenge`, `runRef` | `apps/worker/src/integration/handlers/flow.ts`, `challenge.ts` |
| Nghiệp vụ và dữ liệu | Xác định inbox, tạo liên hệ/hội thoại, ghi tin, tracking, MAC, thread control, AI pause | `packages/channel-registry/src/registry.ts`, `packages/business/src/`, `packages/database/src/` |
| Automated response | Xếp job phản hồi, smart delay, dedupe, khớp keyword, bàn giao flow/AI trong worker AI | `packages/automated-response/src/` |
| Realtime, event bus, notification | Phát `messageCreated`, `message:received`, analytics, push notification cho tin nhắn mới | `packages/business/src/platform/realtime-broadcast.ts`, `apps/worker/src/events/`, `apps/worker/src/integration/handlers/received-message.ts` |
| Cổng webchat | `POST /api/guest/messages` lưu tin và định tuyến trực tiếp trong builder, không đi qua webhook kênh | `apps/builder/src/app/api/guest/messages/route.ts`, `apps/builder/src/features/messages/actions/create-webchat-message.action.ts` |

## Luồng chính

```mermaid
sequenceDiagram
  autonumber
  participant P as Kênh nhắn tin
  participant B as Builder webhook
  participant H as Integration handler
  participant Q as BullMQ
  participant W as Worker integration
  participant DB as PostgreSQL
  participant N as Đích bàn giao

  P->>B: POST /integrations/{type}/webhook
  B->>B: Chọn credential, tenant và kênh
  B->>H: handleRequest(config, req, queue)
  H->>H: Xác thực chữ ký, tách sự kiện
  H->>Q: add incomingMessage (hoặc echo, status, reaction)
  H-->>P: 200 OK, hoặc 4xx khi từ chối
  Q->>W: Job incomingMessage
  W->>W: Chặn workspace bị khóa, parse payload theo kênh
  W->>DB: Tìm hoặc tạo Contact, ContactInbox, Conversation
  W->>DB: Lưu Message và Attachment, dedupe theo sourceId
  W->>N: messageCreated, message:received, notification
  W->>N: challenge, automated response, handoff reentry, story
  Note over Q,W: Job hoàn tất, BullMQ ghi nhận kết quả
```

### 1. Webhook vào builder

`apps/builder/src/app/integrations/[...integration]/route.ts` là cửa vào chung, nằm trong `PUBLIC_ROUTES` nên không đi qua đăng nhập. Route nhận `GET` và `POST` theo dạng `/integrations/{integrationType}/{action}`; `action` là `callback` (OAuth/kết nối) hoặc `webhook` (tin nhắn vào). Với `webhook`, đường dẫn hợp lệ chỉ có hai dạng:

- `/integrations/{type}/webhook`: dùng credential nền tảng hoặc credential theo tenant/custom domain.
- `/integrations/{type}/webhook/c/{credentialId}`: credential-scoped, chỉ bật trên môi trường cloud; route xác minh credential thuộc đúng `type` và có chủ sở hữu.

Một số kênh có route hoặc tham số riêng vì định danh không nằm trong body theo cách chung:

| Kênh | Định danh và xác thực | Ghi chú |
| --- | --- | --- |
| WhatsApp | `phoneNumberId`; `GET` handshake bằng `verifyToken`; `POST` xác minh HMAC-SHA256 `X-Hub-Signature-256` trên raw body, sai hoặc thiếu trả `401` | Manual integration dùng route riêng `/integrations/whatsapp/webhook/{integrationId}`; nếu integration không có app secret thì chấp nhận unverified theo policy `legacy-unverified` và chỉ ghi cảnh báo |
| Messenger | `pageId`; `GET` kiểm tra `hub.verify_token`; `POST` xác minh `x-hub-signature-256` | Thiếu/sai chữ ký hoặc payload rỗng trả `400` |
| Instagram | `igId`; xác thực như Messenger | Nếu integration được nối qua Facebook (`row.type = "facebook"`) thì dùng handler `instagramFacebook` |
| Threads | `appId` trên query; `GET` kiểm tra `hub.verify_token`, `POST` xác minh `x-hub-signature-256` | Chỉ nhận sự kiện bình luận (`incomingComment`); Threads chưa có runtime tin nhắn trực tiếp |
| Telegram | `botId` trên query; header `X-Telegram-Bot-Api-Secret-Token` | Bot cũ chưa lưu secret vẫn nhận tin nhắn trực tiếp; nhóm/kênh đi sang `channelAudienceEvent`, không vào `incomingMessage` |
| LINE | `channelId` trên query; HMAC-SHA256 dạng base64 so với `x-line-signature`, sai trả `401`; `destination` phải khớp `botUserId` | `channelId` không còn tồn tại thì trả `200 OK` để LINE ngừng gửi lại; group/room bị bỏ qua |
| Zalo | `oaId`; kiểm tra `app_id` khớp `clientId`; event follow được xác minh chữ ký trước khi tính điểm | Kiểm tra chữ ký cho tin nhắn đang bị tắt trong mã; `user_seen_message` đi sang đánh dấu đã đọc, `oa_send_*` đi echo |
| Zalo Personal | `zaloUid` trên query; HMAC-SHA256 `X-Zalo-Personal-Signature`, fail closed khi thiếu secret | Mọi tin nhắn nhóm đều được đưa vào hàng đợi để lưu Inbox; worker áp dụng `groupReplyConfig` để quyết định có tự động trả lời hay lưu yên lặng (`suppressAutomation` + `isQuietDelivery`); tin của chính tài khoản đi echo |
| TikTok | `openId`; xác minh HMAC `TikTok-Signature` trên raw body | `authorization.removed` được xử lý ngay tại route; `im_receive_msg` vào tin nhắn, `im_send_msg` vào echo với delay 2 giây |
| Webchat | Không có webhook kênh; khách gọi `POST /api/guest/messages` | Xác thực access token, origin cho phép và rate limit; builder lưu tin và định tuyến trực tiếp |

Route cũng là nơi chọn credential cho các kênh dùng chung. Trên cloud, thứ tự là: credential trong URL (`/c/{credentialId}`), rồi tới header `x-domain`. Nếu domain là broker thì dùng credential nền tảng; nếu là custom domain của tenant đang active thì bắt buộc dùng credential riêng của chủ tenant (`requireOwnCredential`), không fallback về credential nền tảng. Ngoài cloud, route luôn dùng credential nền tảng. Không tìm thấy credential hoặc tenant/custom domain không hợp lệ thì trả `404 Integration is not configured`.

Với webhook theo credential, `createCredentialScopedQueue` còn kiểm tra job có thuộc đúng chủ credential hay không: nó đọc `integrationIdentifier`/`integrationType` (hoặc `phoneNumberId` của WhatsApp) từ payload, tra inbox tương ứng và so owner của workspace với chủ credential. Job của inbox thuộc chủ khác bị bỏ qua kèm cảnh báo, không được xếp vào queue.

### 2. Xếp job vào hàng đợi

Handler của kênh (chạy trong builder) chỉ xác thực và tách sự kiện, sau đó gọi `queue.add(...)`. Queue mà route truyền xuống là queue có scope: nó gắn thông tin cho `providerAccountEvent` và, với `messageStatus`, tính `continuesFlow` để quyết định có giữ status lại cho flow hay không. Sau đó `enqueueIntegrationJob` chọn queue đích:

- `incomingMessage` (tin khách), postback, `messageReaction`, `incomingComment`, `channelAudienceEvent`, `sendFlow`… vào queue `integration`.
- `incomingMessageEcho`, `contactMarkAsRead`, và `messageStatus` khi `continuesFlow !== true` vào queue `low`; status còn `continuesFlow` ở lại `integration`.

Bốn route đặc thù (Telegram, LINE, Zalo Personal và Threads) nhận thẳng `integrationQueue` thay vì queue scope, nên job của chúng không đi qua bước chuyển `low`; các kênh này cũng không đẩy echo/status/read receipt vào `low`. WhatsApp manual integration dùng queue scope với `kind: "manualIntegration"` và ghim `phoneNumberId` để một endpoint không ký được không thể bơm sự kiện cho số khác.

Các job tin nhắn từ webhook kênh hầu như không đặt `jobId` tùy ý, trừ WhatsApp: `wa-msg-{phoneNumberId}-{messageId}` và `wa-status-...`, kèm `removeOnFail: true` để job đã fail không chặn redelivery. TikTok delay echo 2 giây để tránh echo đến trước khi lệnh gửi hoàn tất. Mọi kênh còn lại dựa vào dedupe `sourceId` ở bước lưu.

### 3. Worker xử lý job

Worker `integration` (`apps/worker/src/integration/worker.ts`) nhận mọi job loại tin nhắn. Trước khi vào handler, nó:

1. Suy ra `workspaceId` từ payload (với tin nhắn là cặp `integrationType`/`integrationIdentifier`); nếu workspace hoặc owner đang bị chặn thì bỏ qua job, không retry và không đưa vào dead-letter.
2. Chạy trong ngữ cảnh webhook (`runIntegrationJobWithWebhookContext`) để giữ cờ `channelOriginated` cho trigger/webhook và bọc xử lý integration mồ côi: `IntegrationNotFoundError` được ghi cảnh báo, dọn subscription Meta nếu có thể, rồi hoàn tất job thay vì retry vô hạn.
3. Bọc bởi `deferOnLockContention`: nếu job thua tranh chấp khóa phân tán (ví dụ khi nhiều liên hệ mới cùng lúc), job được đưa vào delayed set và thử lại theo backoff có jitter thay vì đốt một trong hai lần thử.

Với `incomingMessage` và `incomingMessageEcho`, worker gọi `processIncomingMessage(job.data.data)`. Worker `low` gọi cùng handler đó cho echo; cho `messageStatus` và `contactMarkAsRead` nó gọi các handler trong `handlers/message-status.ts` và `handlers/conversation.ts`. Echo không phải "tin của khách": nó được lưu, nhưng không bao giờ khớp các rule đầu vào của liên hệ và không chạy routing như tin khách.

### 4. `processIncomingMessage` và `receiveMessage`

`processIncomingMessage` (`apps/worker/src/integration/handlers/incoming-message.ts`) là lớp điều phối; `receiveMessage` (`handlers/received-message.ts`) làm phần nặng. Trình tự:

1. **Xác định inbox và integration.** `receiveMessage` tra integration theo kênh và định danh: WhatsApp theo `phoneNumberId`, Messenger theo `pageId`, Instagram theo `igId`, Telegram theo `botId`, Zalo theo `oaId`, Zalo Personal theo `zaloUid`, LINE theo `channelId`, TikTok theo `openId`, Threads theo `threadsUserId`. Từ đó lấy `Inbox`, `Integration`, workspace và cấu hình storage của tenant.
2. **Parse payload theo kênh.** Worker gọi `runChannelHandler("message", "receiveMessage", ...)` của integration. Parser trả về `IncomingMessage` (text, media, content attributes, `sourceId`, thời điểm xảy ra), `IncomingContact` (định danh kênh, tên, ảnh, hồ sơ), postback/quick reply nếu có, `ref`, referral, `threadControl` (standby/owner) và thông tin thương mại. Parser trả `null` khi sự kiện không có nội dung lưu được; worker ghi cảnh báo và bỏ qua job thay vì retry.
3. **Xác định trạng thái tự động hoá.** Một delivery standby (thread do responder khác sở hữu) hoặc cờ `suppressAutomation` từ parser (history import, self echo) đặt `suppressAutomation = true`; `canAutomate` chỉ đúng khi workspace đang active và không bị suppress. Tin nhắn có thể kèm `threadControl.delivery = "owner"` hoặc `"standby"`; trạng thái này được ghi vào `ContactInbox` và tin standby được đánh dấu để nhận diện về sau.
4. **Tạo liên hệ và hội thoại.** `detectContactAndConversation` tìm `ContactInbox` theo danh tính kênh; nếu chưa có thì tạo `Contact`, `ContactInbox` và `Conversation` trong cùng giao dịch, có lấy hồ sơ kênh khi kênh hỗ trợ và áp dụng giới hạn MAC (monthly active contacts) cho liên hệ mới. Hai tin đầu tiên của cùng một người đến đồng thời sẽ giải quyết tranh chấp bằng unique index: bên thua đọc lại bản ghi thắng thay vì làm hỏng job. Với hội thoại bình luận, `sourceConversationId` (ví dụ id bài viết) là khóa hội thoại; tin nhắn trực tiếp dùng hội thoại DM theo liên hệ.
5. **Làm sạch và làm giàu trước khi lưu.** `receiveMessage` sửa hướng tin story reply của liên hệ mới, thay nhãn nút cho postback Skip, ghi nhận nội dung thương mại (cart/sản phẩm) nếu kênh báo, tự bỏ chặn liên hệ nếu đang bị chặn, và cập nhật `phoneNumber`/`email` từ text tin nhắn đến (trừ tin outgoing và history import). Với tin dạng ảnh/tệp, parser trả `attachments` (đã tải về storage hoặc còn là URL lazy của provider); worker lưu chúng cùng tin, xếp hàng tối ưu ảnh nền nếu cần, và resolve URL qua media proxy trước khi đẩy realtime. Tệp trả lời Flow (form) không được coi là đầu vào media cho keyword.
6. **Lưu tin idempotent.** `saveAndBroadcastMessage` khóa `ingress:conv:{conversationId}`, kiểm tra trùng theo `sourceId` trong cùng `contactInbox`/hội thoại (cửa sổ 24 giờ) rồi mới chèn; unique index `Message_source_dedup_idx` là chốt chặn cuối. Nếu tin đã tồn tại, `isNew = false`: không cập nhật tracking, không phát realtime/event/notification và không chạy lại các hành động flow. Ngoại lệ được xử lý riêng là ghi nhận ownership của thread và tap Skip (nếu có). Bản ghi mới kèm `Attachment`, cập nhật tracking `ContactInbox` (`lastMessageAt`, `lastIncomingMessageAt`, `lastUserInput*`, `lastStoryId`, `contactRepliedAt`…), rồi phát các sự kiện mới.
7. **Tác dụng phụ của tin mới.** Với tin không phải echo của chính lần gửi đã biết, worker ghi nhận hội thoại, phát realtime `messageCreated`, phát `message:received`, xếp push notification cho tin đến, và với echo tin do người dùng gửi từ app kênh (không phải InboxOS) thì ghi nhận staff reply để tạm dừng AI và kiểm tra automated response phía outbound. Với tin echo là của một lần gửi nội bộ, các bước trên được bỏ qua để bot không tự trả lời chính mình.
8. **Hành động gắn với nội dung đặc biệt.** Khi tin mới (hoặc bản standby được owner delivery nâng cấp) và `canAutomate`, `receiveMessage` xếp các job: postback/quick reply vào flow, `captureTemplateFlowResponse` cho WhatsApp Flow, `replyToInboundCart` cho giỏ hàng, `runRef` cho referral, cùng sự kiện thương mại/quảng cáo nếu có. Tap nút Skip của một step được xử lý riêng bằng job `resolveStepInput` và đánh dấu để không bị route lại như câu trả lời gõ tay. Với standby, các hành động này không chạy cho tới khi owner delivery của cùng tin đến và nâng cấp bản ghi standby; claim nâng cấp là nguyên tử nên chỉ một delivery thắng.
9. **Trả dữ liệu routing.** `receiveMessage` trả `message`, `conversation`, postback/quick reply, `channelType`, `inboxId`, `inboxChannel`, `suppressAutomation`, `standbyCopy`… cho `processIncomingMessage`. Nếu không có tin mới (`message = null`) hoặc tin trùng, `processIncomingMessage` dừng ngay tại đây.

### 5. Định tuyến sau khi lưu và điểm bàn giao

`processIncomingMessage` mới là nơi quyết định "tin nhắn này đi đâu". Các điều kiện loại trừ chạy trước: câu trả lời quyền gọi WhatsApp được ghi nhận trạng thái và dừng; delivery standby/dịch sử dừng; tap Skip đã có job riêng thì dừng; story reply/mention được xét trước mọi so khớp keyword. Phần còn lại đi qua `resolveIncomingTextRouting` (`apps/worker/src/integration/routing.ts`), với kết quả:

- **Chưa có đầu vào hành động nào** (không có text, attachment hay vị trí từ liên hệ): không route; nếu không phải postback/quick reply thì phát fallback analytics.
- **Hội thoại đang bị tắt bot / chờ người** (`conversationService.ensureActive` trả `false`): nếu đang có challenge chờ thì im lặng; nếu có text thì đẩy `handoffReentry`; media không text thì không route.
- **Hội thoại đang active và có challenge chờ** (ví dụ Get User Data đang chờ ảnh): mọi đầu vào hành động (text, attachment, vị trí) đi vào `runChallenge`, kèm job id `questionnaire-challenge-{conversationId}-{messageId}`.
- **Hội thoại active, không có challenge, có text hoặc media thuộc loại keyword** (ảnh/video/audio): gọi `automatedResponseService.enqueue` để xếp automated response.
- **Không còn nhánh nào khớp:** không route.

Bảng điểm bàn giao chính:

| Đích | Job hoặc sự kiện | Điều kiện | Tài liệu chuyên sâu |
| --- | --- | --- | --- |
| Flow runtime | `runChallenge`, `runFlowPostback`, `runFlowQuickReply` (queue `integration`); `sendFlow` khi rule keyword có `flowId`; `runRef` | Challenge chờ; postback/quick reply; keyword gắn flow; referral | [Thực thi flow](flow-runtime.md) và [docs/flows.md](../../flows.md) |
| AI trả lời | `processAutomatedResponse` trên queue `aiAgent`; `processHandoffReentry`; `processStoryReplyAutomation`, `processStoryMentionAutomation` | Automated response; hội thoại chờ người có text; story reply/mention | [AI trả lời và bàn giao](ai-replies.md) |
| Realtime | Sự kiện `messageCreated` ghi vào stream `rt:{shard}` | Tin mới được lưu | [docs/realtime.md](../../realtime.md) |
| Event bus / analytics | `message:received` trên `events:message`; `analytics:dashboard` (`contact:created`, `message:bot_received`); `contactCreated` cho trigger `newContact` | Tin mới, fallback, liên hệ mới | [docs/scaling-messaging.md](../../scaling-messaging.md) |
| Push notification | Job `notifyIncomingMessage` trên queue `notification` | Tin đến mới, job id `notify-incoming-{messageId}` | [docs/push-notifications.md](../../push-notifications.md) |
| Trigger / webhook | `contactCreated` qua emitter `packages/events` | Liên hệ mới, trừ history import | [Bản đồ workflow](README.md) |

Về automated response, `packages/automated-response/src/enqueue-message.ts` chỉ xếp job chứ chưa trả lời: nó xác định timing, ghi job `processAutomatedResponse` với `delay` và dedupe, rồi ghi thêm một entry vào SimpleQueue theo hội thoại. Job id là `automated-response-{messageId}`, khóa dedupe là `automated-response:{conversationId}-{contactInboxId}:messages`; nếu tin chỉ có media mà không khớp rule keyword inbound nào thì `enqueue` trả `false` và không xếp job. Việc khớp keyword, trả lời bằng flow/text, gọi AI agent/router hay Default Reply diễn ra trong worker AI; xem [AI trả lời và bàn giao](ai-replies.md). Smart delay chỉ áp dụng khi workspace có cấu hình delay hợp lệ, không khớp keyword và có responder bất đồng bộ (AI agent mặc định hoặc Global Router); nếu không, dùng delay mặc định 2 giây (`AUTOMATED_RESPONSE_DELAY_SECONDS`).

### 6. Trạng thái giao nhận, đã đọc và phản ứng

Ba loại job phụ trợ này dùng chung hạ tầng tin nhắn nhưng không đi qua `receiveMessage`:

- **Trạng thái giao nhận (`messageStatus`)** đến chủ yếu từ WhatsApp (`delivered`, `read`, `failed`). Status thường nằm trên `low`; nếu `messageStatusBranchService` báo nút Delivered/Failed của template có nối flow thì route gắn `continuesFlow = true` và giữ job trên `integration`. Handler tra `ContactInbox` theo định danh người nhận, tìm tin theo `sourceId` trong hội thoại, rồi phát `message:delivered` kèm `message:received`, `message:seen` kèm `markReadByContact`, hoặc `message:failed` với `willRetry: false`; với template WhatsApp, nút trạng thái nối flow sẽ gọi `runFlowPostback`.
- **Đánh dấu đã đọc (`contactMarkAsRead`)** đến từ Messenger, Instagram hoặc Zalo (`user_seen_message`), đi trên `low`. Handler tra hội thoại DM theo `ContactInbox` rồi gọi `markReadByContact` và phát `message:seen`.
- **Phản ứng (`messageReaction`)** đến từ WhatsApp, Messenger, Instagram và đi trên `integration` (không thuộc nhóm `low`). Handler ghi một dòng hoạt động `Reacted ...` hoặc `Removed a reaction` với `sourceId = {messageId}-reaction-{action}`, cố ý bỏ qua `saveAndBroadcastMessage` để không tính MAC hay phát `message:received`; dòng mới vẫn được đẩy realtime và tính điểm leaderboard.

## Nhánh, lỗi và idempotency

### Cây quyết định sau khi lưu

```mermaid
flowchart TD
  S["Tin nhắn mới đã lưu và trả về từ receiveMessage"] --> SUPP{"suppressAutomation?"}
  SUPP -->|"có"| STOP1["Dừng: chỉ lưu, không tự động hoá"]
  SUPP -->|"không"| CALL{"Là câu trả lời quyền gọi WhatsApp?"}
  CALL -->|"có"| STOP2["Ghi trạng thái quyền gọi rồi dừng"]
  CALL -->|"không"| SKIP{"Là tap Skip của step?"}
  SKIP -->|"có"| STOP3["Đã xếp resolveStepInput, dừng routing"]
  SKIP -->|"không"| STORY{"Tin từ liên hệ có phải story reply/mention?"}
  STORY -->|"dispatch được"| STORYJ["aiAgent: story automation"]
  STORY -->|"không"| INPUT{"Có đầu vào hành động?"}
  INPUT -->|"không"| FALL1["Không route, phát fallback analytics"]
  INPUT -->|"có"| ACT{"Hội thoại đang active?"}
  ACT -->|"không, đang có challenge"| FALL2["Không route, không analytics"]
  ACT -->|"không, có text"| HANDOFF["aiAgent: handoff reentry"]
  ACT -->|"không, media"| FALL2
  ACT -->|"có"| CHAL{"Có challenge đang chờ?"}
  CHAL -->|"có"| CHALJ["integration: runChallenge"]
  CHAL -->|"không"| KEY{"Có text hoặc media keyword?"}
  KEY -->|"có"| AUTO["aiAgent: automated response"]
  KEY -->|"không"| FALL3["Không route, phát fallback analytics"]
```

- **Story automation** chạy trước routing: story reply luôn được đẩy sang `aiAgent`; story mention chỉ được đẩy khi hội thoại active và không có challenge chờ (nếu có challenge, mention quay về đường thường để media của mention có thể trả lời challenge).
- **Postback và quick reply** không đi qua cây trên: chúng được xếp flow action ngay trong `receiveMessage`. `enqueueFlowAction` gắn dedupe `automated-response:flow-action:{conversationId}-{contactInboxId}:{hash(action)}` và delay theo timing mặc định; trường hợp có `waFlowResponse` thì bỏ debounce. Việc khớp action và chạy flow nằm ở `runFlowPostback`/`runFlowQuickReply`.
- **Fallback analytics:** khi rơi vào "không route", `processIncomingMessage` phát `analytics:dashboard` với `message:bot_received`, `routeType: "fallback"`, `result: "fallback"` và `metadata.fallbackReason` là `no_content` (không có text) hoặc `not_from_contact` (có text nhưng không phải tin của liên hệ). Tin có postback/quick reply không phát fallback này.
- **Media không khớp keyword:** bị chặn hai lần. Ở routing, media không phải ảnh/video/audio (ví dụ tài liệu) không có `hasKeywordMedia` nên rơi vào "không route". Ở `enqueueMessage`, tin không có text nhưng có attachment chỉ được xếp khi có ít nhất một rule keyword inbound khớp; nếu không, `enqueue` trả `false` và fallback analytics được phát. Vì vậy AI agent/Global Router không trả lời ảnh, video hay voice note trống.
- **Workspace không active (`isActiveNow = false`):** `canAutomate` sai nên các hành động có cổng trong `receiveMessage` (postback/quick reply, ref, thương mại, kiểm tra keyword outbound) bị bỏ; tin vẫn được lưu và job automated response vẫn có thể được xếp, nhưng worker AI tự kiểm tra lại trạng thái workspace và dừng.
- **Hội thoại bị tắt bot:** automated response job (nếu đã xếp trước đó) dừng ở worker AI; ở đường live, tin text được đưa sang handoff reentry để classifier quyết định có mở lại bot. Challenge đang chờ thì không tiêu thụ tin khi bot đang tắt.

### Webhook bị từ chối, payload rỗng và lỗi xác thực

| Tình huống | Kết quả tại route |
| --- | --- |
| Sai hoặc thiếu chữ ký | WhatsApp và LINE trả `401`; Messenger, Instagram, Threads, Zalo Personal, TikTok, Telegram trả `400` theo exception mặc định của kênh; không có job nào được xếp |
| `app_id`/`destination` không khớp cấu hình | Threads, Zalo, LINE trả `400`; LINE còn kiểm tra đích đến khớp `botUserId` |
| Body rỗng hoặc không đọc được | Trả `400` ở các kênh kiểm tra body (Threads, Telegram, TikTok, LINE, Zalo Personal, Zalo) |
| Payload không nhận dạng được | Một số kênh cố ý `ack` rồi bỏ (Threads schema mismatch, TikTok payload không hợp lệ, Zalo event không có `message`, LINE group/room); một số khác trả lỗi để provider sửa hoặc thử lại |
| Không xác định được integration/credential | Route trả `404`: thiếu credential, custom domain không active, tenant bị tắt, hoặc credential-scoped trên môi trường không phải cloud. LINE với `channelId` lạ trả `200`; TikTok/Telegram với bot/tài khoản không tìm thấy trả `404` |
| Job thuộc inbox của chủ credential khác | `createCredentialScopedQueue` ghi cảnh báo và bỏ job; không có side effect |
| Route hoặc method không hợp lệ | `404` (sai cấu trúc đường dẫn) hoặc `400` (method không hỗ trợ, handler chưa cài đặt) |
| WhatsApp manual integration chưa hoàn tất GET handshake | `POST` bị trả `403 Webhook not verified`; handshake sai `verify_token` trả `403` |
| Lỗi Redis/DB khi xếp job | Lỗi lan ra response để provider redeliver; WhatsApp trả lỗi theo `SdkException` (mặc định `400`), LINE trả `500` cho lỗi nội bộ để redelivery chạy lại cả batch |

Ở phía worker, "không xác định được inbox" biểu hiện là `IntegrationNotFoundError` khi tra integration theo định danh; `runIntegrationJobWithWebhookContext` bắt lỗi này, dọn subscription Meta nếu còn và hoàn tất job thay vì retry. Integration type không được đăng ký hoặc lỗi không mong đợi khác thì job fail và đi theo chính sách retry của queue.

### Worker lỗi, retry, redelivery và dedupe

```mermaid
flowchart TD
  E["Yêu cầu webhook hợp lệ"] --> ENQ{"Xếp job thành công?"}
  ENQ -->|"không"| ENQERR["Trả lỗi cho provider, provider có thể redeliver"]
  ENQ -->|"có"| RUN["Worker chạy job"]
  RUN -->|"thua khóa phân tán"| DEFER["Đưa vào delayed set, thử lại có jitter"]
  DEFER --> RUN
  RUN -->|"lỗi tạm thời"| RETRY{"Còn lượt thử?"}
  RETRY -->|"còn"| RUN
  RETRY -->|"hết"| FAIL["Job thất bại, redelivery có thể tạo job mới"]
  RUN -->|"ok"| DED{"sourceId đã có trong hội thoại?"}
  DED -->|"có"| DUP["isNew=false: không side effect, không automation"]
  DED -->|"chưa"| SAVE["Lưu tin và chạy automation một lần"]
  SAVE -->|"owner delivery nâng cấp standby"| PROMOTE["Promote một lần rồi chạy automation"]
```

- **Retry mặc định:** job trên `integration`/`low` có `attempts: 2` và backoff exponential 5 giây; integration worker giữ lock ít nhất 10 phút nên job bị bỏ dở chỉ được giao lại sau khi lock hết hạn. Job thua tranh chấp khóa được defer tối đa 8 lần thay vì tiêu lượt thử.
- **Redelivery của provider:** provider quyết định gửi lại khi nhận lỗi hoặc timeout. WhatsApp có job id xác định và `removeOnFail: true`, nên một lần redelivery sau khi job fail đưa lại đúng job đó, còn redelivery sau khi job thành công bị BullMQ chặn theo job id. Các kênh khác có thể tạo job mới cho cùng body, nên chốt chặn thật sự là dedupe ở bước lưu tin.
- **Dedupe theo `sourceId`:** repository khóa `msg:upsert:{conversationId}:{sourceId}`, tra `findBySourceId` trong cửa sổ 24 giờ trước khi chèn, rồi dựa vào unique index `(contactInboxId, sourceId, createdAt)` nếu hai bên cùng chèn. Trùng thì trả bản ghi cũ với `isNew = false`; `receiveMessage` trả `message = null` cho tin không mới, nên `processIncomingMessage` không chạy lại routing.
- **Ngoại lệ có chủ đích:** tap Skip của step vẫn xếp `resolveStepInput` cả khi tin đã tồn tại, vì thao tác này idempotent và nếu lần trước lỗi sau khi lưu thì retry phải xếp lại được. Delivery owner của một bản standby đã lưu trước đó được nâng cấp đúng một lần và chạy automation. Tin không có `sourceId` không có chốt dedupe theo provider, nên có thể bị lưu hai lần nếu redelivery không có job id; đây là lý do các parser cần giữ `sourceId` ổn định.
- **Không có nội dung:** parser trả `null` thì bỏ qua job và ghi cảnh báo; tin có lưu nhưng không có đầu vào hành động thì đi vào fallback analytics. Chúng không làm fail job.
- **Liên hệ mới vượt MAC:** khi không thể nhận thêm liên hệ mới, worker ném `UnrecoverableError("contact_mac_limit_reached")`: job fail ngay và không retry; lỗi được ghi để cảnh báo (provider vẫn có thể redeliver webhook và sẽ bị từ chối lại).
- **Workspace hoặc owner bị chặn:** job dừng trước khi vào handler (`isBlockedWorkspace` ở integration và AI worker; `withBlockedOwnerGuard` ở low worker); không retry, không dead-letter.
- **Integration mồ côi:** job bị coi là hoàn tất sau khi dọn subscription nếu có, để webhook còn sót không tạo vòng retry.
- **Auto-reply to unanswered messages:** khi lượt xếp automated response bị mất (lỗi tạm thời, worker restart, AI pause) và workspace bật tính năng, cron 5 phút `sweepAutoReplyUnreplied` sẽ tìm tin đến chưa được trả lời trong cửa sổ lookback và xếp lại đúng helper `enqueueAutomatedResponseJob` (cùng job id, dedupe key và SimpleQueue entry). Sweep bỏ qua media-only, bot đang tắt, hội thoại đang bị AI pause và tin đã có marker; xem [docs/auto-reply-unreplied.md](../../auto-reply-unreplied.md).
- **Hàng đợi chậm:** tin nhắn vào là live traffic không priority, nên nó đi trước broadcast/sequence (priority 5) và missed-comment replay (priority 10) trên `integration`. Echo/status/read receipt nằm trên `low` để không xếp trước tin khách. Worker log độ sâu `integration`, `chat`, `low` mỗi 60 giây; nhiều job `waiting` ở `integration` là tín hiệu cần tăng `INTEGRATION_WORKER_CONCURRENCY`, còn `prioritized` là các đợt gửi hàng loạt đang chờ live traffic. Khi quá tải, tin vẫn được retry/dedupe như trên, nhưng phản hồi sẽ chậm; xem [docs/scaling-messaging.md](../../scaling-messaging.md).

### Khi nào bỏ qua tự động hoá

| Tình huống | Hành vi |
| --- | --- |
| Delivery standby (thread do Meta AI/responder khác sở hữu) | Tin được lưu và ghi nhận ownership; không story, không routing, không fallback analytics. Owner delivery sau đó nâng cấp bản standby và chạy automation một lần |
| History import hoặc self echo do parser đánh dấu | Tin được lưu; không tạo trigger `contactCreated`, không chạy automated response; history import còn tránh ghi đè thông tin liên hệ và tránh tự bỏ chặn |
| Echo của tin do chính InboxOS gửi | Không coi là staff reply, không kiểm tra keyword outbound, không trả lời; routing coi là không có đầu vào hành động và phát fallback analytics (`not_from_contact` nếu có text), trừ khi parser đánh dấu `suppressAutomation` |
| Câu trả lời quyền gọi WhatsApp | Ghi trạng thái quyền gọi (kể cả cho standby) rồi dừng |
| Tap Skip của step | Xếp `resolveStepInput`; không route text của tap vào challenge |
| Tin không có text/attachment/location từ liên hệ | Không route; fallback analytics nếu không phải postback/quick reply |
| Tin có postback hoặc quick reply | Flow action được xếp trong `receiveMessage`; không đi qua routing text/media |
| Hội thoại đang chờ người và có challenge chờ | Im lặng; không tiêu thụ challenge |
| Hội thoại đang chờ người, tin là media không text | Không route |
| Media không phải ảnh/video/audio, hoặc media-only không khớp keyword | Không route; fallback analytics |
| Tin có text hoặc ảnh/video/audio, hội thoại active, không challenge | Automated response (keyword rồi AI/router/Default Reply ở worker AI) |
| Workspace không active | Bỏ các hành động có cổng `canAutomate`; worker AI dừng automated response |
| Workspace/owner bị chặn | Worker dừng job, không retry |

## Dữ liệu và trạng thái

### Bảng và trường chính

| Dữ liệu | Trường khóa | Ý nghĩa trong luồng |
| --- | --- | --- |
| `Contact` | `id`, `workspaceId` | Người liên hệ; có thể được tạo từ `ContactInbox` kênh hoặc tìm lại theo danh tính |
| `ContactInbox` | `(contactId, inboxId)`, `sourceId`, `sourceUserId`, `sourceParentUserId` | Liên kết liên hệ với một inbox; giữ tracking `firstInteractionAt`, `lastMessageAt`, `lastIncomingMessageAt`, `lastStoryId`, `lastUserInput`, `lastUserInputType`, `contactLastReadAt`, `referral`, và trạng thái thread control `threadControlState`, `threadOwnerRole`, `threadControlUpdatedAt` |
| `Conversation` | `(workspaceId, contactId, sourceId)`; DM có unique theo liên hệ; `channelConversationId` nằm trong `additionalAttributes` | Hội thoại nhận tin; giữ `botEnabled`, `botResumeAt`, `additionalAttributes.challenge`, `archivedAt` |
| `Message` | `(id, createdAt)`, `contactInboxId`, `sourceId`; unique `Message_source_dedup_idx (contactInboxId, sourceId, createdAt)` | Tin nhắn; phân biệt `senderType` (`contact`/`user`/`bot`/`api`/`system`), `messageType` (`incoming`/`outgoing`/`activity`), `contentType` (`text`/`location`/`refLink`; media nằm ở `Attachment`), `type` (`message`/`comment`), `parentId`, `contentAttributes` (story, Flow response, giỏ hàng, referral, marker standby) |
| `Attachment` | `messageId`, `messageCreatedAt`, `originPath` | Media của tin; được tạo cùng tin và có thể được tối ưu ảnh nền sau |
| `Inbox` / `Integration*` | `inboxId`; định danh kênh (`phoneNumberId`, `pageId`, `igId`, `botId`, `oaId`, `zaloUid`, `channelId`, `openId`, `threadsUserId`, …) | Xác định workspace, credential và parser của kênh |
| `Workspace` | `smartResponseDelaySeconds`, `isActive`, lịch hoạt động | Quyết định smart delay và `canAutomate` |

Tin nhắn trong hội thoại được ghi theo thứ tự thời gian tương đối với `conversation.createdAt`; nếu tin lịch sử cũ hơn mốc hội thoại, `recordEarliestMessageAt` được cập nhật để tin không bị ẩn khỏi danh sách.

### Khóa dedupe, idempotency và hàng đợi

| Khóa | Nơi dùng | Mục đích |
| --- | --- | --- |
| `ingress:conv:{conversationId}` | `saveAndBroadcastMessage` | Tuần tự hóa insert → tracking → realtime → notification → event bus cho một hội thoại |
| `msg:upsert:{conversationId}:{sourceId}` | Repository `Message` | Chặn hai lần insert cùng `sourceId` trong một hội thoại |
| `sourceId` + `(contactInboxId, sourceId, createdAt)` | `Message` | Chống trùng khi provider redeliver; `sourceId` thường là id tin nhắn của provider |
| `automated-response-{messageId}` | BullMQ `aiAgent` | Job id của một lượt automated response |
| `automated-response:{conversationId}-{contactInboxId}:messages` | BullMQ deduplication và SimpleQueue | Gom các enqueue trùng của cùng hội thoại/contactInbox; đầu vào cho `processPendingMessages` |
| `automated-response:flow-action:{conversationId}-{contactInboxId}:{hash(action)}` | BullMQ `integration` | Debounce postback/quick reply |
| `questionnaire-challenge-{conversationId}-{messageId}` | BullMQ `integration` | Một lần chạy challenge cho mỗi tin |
| `handoff-reentry-{messageId}` | BullMQ `aiAgent` | Một lần phân loại handoff reentry cho mỗi tin, TTL 5 phút |
| `story-reply-auto-{messageId}`, `story-mention-auto-{messageId}` | BullMQ `aiAgent` | Một lần story automation cho mỗi tin |
| `template-flow-response-{messageId}` | BullMQ `integration` | Một lần ghi nhận Flow response từ template |
| `step-input-{conversationId}-{challengeId}` | BullMQ deduplication | Gom các lượt resolve cùng một challenge bước |
| `notify-incoming-{messageId}` | BullMQ `notification` | Một push notification cho mỗi tin |

Các marker trạng thái đáng chú ý: `Message.contentAttributes` có thể mang story reply, Flow response, giỏ hàng/sản phẩm, referral; tin standby mang marker `threadControlDelivery = "standby"` để owner delivery biết cần nâng cấp. `Conversation.additionalAttributes.challenge` giữ challenge đang chờ (bước flow hoặc quick reply). `ContactInbox.threadControlState`/`threadOwnerRole` phản ánh ai đang sở hữu thread theo Conversation Routing của Meta.

## Ghi chú vận hành

- **Cấu hình webhook:** mỗi kênh cần đúng URL, verify token và secret; với cloud, custom domain phải active và tenant phải active, credential của tenant là bắt buộc. Webhook theo credential chỉ dùng trên cloud. Với WhatsApp manual integration, phải hoàn tất GET handshake trước khi POST được chấp nhận.
- **Thứ tự nâng cấp khi đổi routing queue:** triển khai worker trước builder để worker hiểu job `low` mới, rồi mới cho builder chuyển status/echo sang `low`. Rollback theo chiều ngược lại (builder trước worker). Chi tiết và quy trình drain bulk queue nằm trong [docs/scaling-messaging.md](../../scaling-messaging.md).
- **Tinh chỉnh hiệu năng:** `INTEGRATION_WORKER_CONCURRENCY` mặc định 10 (I/O-bound, có thể tăng cùng `DATABASE_POOL_MAX`), `LOW_WORKER_CONCURRENCY` mặc định 30, `AI_AGENT_WORKER_CONCURRENCY` mặc định 5. Chạy `worker integration`, `worker low` và `worker chat` thành tiến trình riêng khi tải cao để bookkeeping không chia sẻ event loop với xử lý tin. `aiAgent` là queue bulk nên có thể nằm trên Redis riêng (`REDIS_QUEUE_BULK_URL`).
- **Quan sát:** worker `integration` log `Queue depth` cho `integration`, `chat`, `low` mỗi 60 giây; các cảnh báo đáng tìm là "Integration handleRequest failed", "Received message has no storable content", "Duplicate message skipped", "Ignoring credential-scoped webhook for another owner's inbox" và "Inbound new-contact rejected: MAC limit reached". Fallback của bot xuất hiện trong analytics với `message:bot_received` và `result: fallback`.
- **Auto-reply to unanswered messages:** là lưới an toàn cho lượt xếp automated response bị mất; bật/tắt theo workspace và không tự gửi nếu không có job tiêu chuẩn. Xem [docs/auto-reply-unreplied.md](../../auto-reply-unreplied.md).
- **Standby và Conversation Routing:** chỉ bật khi số WhatsApp được doanh nghiệp cấu hình routing trong Meta Business Suite; tin standby vẫn hiển thị và được lưu nhưng không chạy tự động hoá. Xem [docs/whatsapp-conversation-routing.md](../../whatsapp-conversation-routing.md).
- **Tắt AI tạm thời:** cơ chế pause AI (theo workspace, lịch, hội thoại hoặc kênh) có thể chặn câu trả lời AI sau khi tin đã được lưu và xếp job; xem [docs/ai-pause.md](../../ai-pause.md).
- **Không thêm kênh mới bằng cách sửa route chung:** thêm kênh phải theo hợp đồng integration (xác thực, parser `receiveMessage`, `sourceId`, handler gửi) và khai báo loại job tương ứng trong `packages/worker-config`; xem [AGENTS.md](../../../AGENTS.md) và `integrations/*`.

## Nguồn và tài liệu liên quan

Tài liệu chuyên sâu:

- [Kiến trúc hệ thống](../architecture.md) và [Bản đồ workflow](README.md).
- [docs/scaling-messaging.md](../../scaling-messaging.md) — hàng đợi, priority, worker mode, quan sát và triển khai.
- [docs/realtime.md](../../realtime.md) — gateway realtime và stream `rt:{shard}`.
- [docs/auto-reply-unreplied.md](../../auto-reply-unreplied.md) — sweep trả lời tin chưa được trả lời.
- [docs/inbound-webhooks.md](../../inbound-webhooks.md) — inbound webhook do người dùng cấu hình (`/api/hooks/{token}`), khác với webhook kênh.
- [docs/whatsapp-conversation-routing.md](../../whatsapp-conversation-routing.md) — thread control, standby/owner delivery.
- [docs/ai-pause.md](../../ai-pause.md), [docs/flows.md](../../flows.md), [docs/push-notifications.md](../../push-notifications.md).

Mã nguồn chính:

- Route và xác thực: [`route.ts`](<../../../apps/builder/src/app/integrations/[...integration]/route.ts>), [`webhook.ts`](<../../../apps/builder/src/app/integrations/[...integration]/webhook.ts>), [`whatsapp/webhook/[integrationId]/route.ts`](<../../../apps/builder/src/app/integrations/whatsapp/webhook/[integrationId]/route.ts>), [`provider-account-route-scope.ts`](../../../apps/builder/src/lib/provider-account-route-scope.ts), [`provider-origin.ts`](../../../apps/builder/src/lib/provider-origin.ts).
- Hợp đồng kênh và đầu vào: [`integrations/*/src/handlers/webhook.ts`](../../../integrations/whatsapp/src/handlers/webhook.ts) (cùng file tương ứng trong `integrations/messenger`, `instagram`, `telegram`, `zalo`, `zalo-personal`, `line`, `tiktok`, `threads`), [`packages/channel-registry/src/registry.ts`](../../../packages/channel-registry/src/registry.ts).
- Hàng đợi và worker: [`packages/worker-config/src/queues/integration/index.ts`](../../../packages/worker-config/src/queues/integration/index.ts), [`packages/worker-config/src/queues/low/index.ts`](../../../packages/worker-config/src/queues/low/index.ts), [`apps/worker/src/integration/worker.ts`](../../../apps/worker/src/integration/worker.ts), [`apps/worker/src/low/worker.ts`](../../../apps/worker/src/low/worker.ts), [`apps/worker/src/integration/job-context.ts`](../../../apps/worker/src/integration/job-context.ts).
- Lưu và định tuyến: [`incoming-message.ts`](../../../apps/worker/src/integration/handlers/incoming-message.ts), [`received-message.ts`](../../../apps/worker/src/integration/handlers/received-message.ts), [`routing.ts`](../../../apps/worker/src/integration/routing.ts), [`challenge.ts`](../../../apps/worker/src/integration/handlers/challenge.ts), [`story-automation-dispatch.ts`](../../../apps/worker/src/integration/story-automation-dispatch.ts), [`message-status.ts`](../../../apps/worker/src/integration/handlers/message-status.ts), [`conversation.ts`](../../../apps/worker/src/integration/handlers/conversation.ts).
- Automated response: [`enqueue-message.ts`](../../../packages/automated-response/src/enqueue-message.ts), [`enqueue-job.ts`](../../../packages/automated-response/src/enqueue-job.ts), [`smart-delay.ts`](../../../packages/automated-response/src/smart-delay.ts), [`constants.ts`](../../../packages/automated-response/src/constants.ts), [`enqueue-flow-action.ts`](../../../packages/automated-response/src/enqueue-flow-action.ts), [`enqueue-handoff-reentry.ts`](../../../packages/automated-response/src/enqueue-handoff-reentry.ts), [`process-messages.ts`](../../../packages/automated-response/src/process-messages.ts), [`dispatch-reply.ts`](../../../packages/automated-response/src/dispatch-reply.ts).
- Bàn giao AI và flow: [`ai-agent/worker.ts`](../../../apps/worker/src/ai-agent/worker.ts), [`automated-response/index.ts`](../../../apps/worker/src/integration/handlers/automated-response/index.ts), [`ai-agent-actions/handoff-reentry.ts`](../../../apps/worker/src/integration/handlers/ai-agent-actions/handoff-reentry.ts), [`story-reply-automation/index.ts`](../../../apps/worker/src/integration/handlers/story-reply-automation/index.ts), [`flow.ts`](../../../apps/worker/src/integration/handlers/flow.ts).
- Dữ liệu và sự kiện: [`schema/message.ts`](../../../packages/database/src/schema/message.ts), [`sharded-message-repository.ts`](../../../packages/database/src/sharding/message/repository/sharded-message-repository.ts), [`realtime-broadcast.ts`](../../../packages/business/src/platform/realtime-broadcast.ts), [`events/message/listener.ts`](../../../apps/worker/src/events/message/listener.ts), [`events/analytics/listener.ts`](../../../apps/worker/src/events/analytics/listener.ts).
- Webchat: [`api/guest/messages/route.ts`](../../../apps/builder/src/app/api/guest/messages/route.ts), [`create-webchat-message.action.ts`](../../../apps/builder/src/features/messages/actions/create-webchat-message.action.ts).
