# Gửi ra và chiến dịch: inbox, broadcast, sequence và push notification

Trang này mô tả cách InboxOS đưa một tin nhắn đi ra kênh: agent gửi tay từ hộp thư, broadcast một lần hoặc lặp lại, sequence theo lịch và push notification cho ứng dụng mobile. Ba luồng gửi kênh (inbox, broadcast, sequence) đều kết thúc ở một lệnh gửi của integration kênh; push đi đường Expo riêng. Khác biệt nằm ở ai chọn người nhận, hàng đợi nào mang job, mức ưu tiên và trạng thái được ghi ở đâu.

## Tóm tắt

- **Agent gửi tay trong inbox.** `messageService.createOutgoing` ghi `Message` outgoing cùng `Attachment`, phát realtime rồi đẩy `sendChannelMessage` vào `chat`. `chat` worker kiểm tra workspace bị đóng băng và quota bot, gọi integration kênh, lưu `sourceId` hoặc `sendError`.
- **Broadcast.** Một broadcast đi qua `draft` (hoặc tạo thẳng) → `scheduled` → `prepareBroadcast` dựng danh sách `ContactOnBroadcast` → `sending` → `sendBroadcast` bàn giao từng lô recipient → `reconcileBroadcasts` chạy lô kế → `finalizeBroadcasts` chốt `sent` hoặc `failed`. Broadcast lặp lại thêm template, cursor và ledger; mỗi slot sinh một child run đi qua đúng pipeline này.
- **Sequence.** Enrollment ghi `ContactOnSequence` và `SequenceDispatch`, xếp dispatch vào 256 bucket ZSET; scheduler producer đẩy `sequenceScheduler`, consumer claim rồi thêm `integration.sendSequenceFlow`; handler chạy flow của bước và `advanceEnrollment` tính bước kế.
- **Push notification.** Tin nhắn vào mới, phân công hội thoại hoặc đơn mới đẩy `notification`; worker gửi Expo Push và xoá device token chết. Push không phải tin nhắn kênh.
- **Ưu tiên và giới hạn.** Trên hàng đợi `integration`, live traffic (không priority) > broadcast/sequence (`priority 5`) > replay bình luận (`priority 10`). Trên `chat`, chỉ bước gửi của broadcast nhận priority 5; bước gửi của sequence không gắn priority riêng. Workspace bị đóng băng bị bỏ qua; bot message quota của owner chặn job bot; kênh bị chặn tài khoản chỉ dừng broadcast.
- Trang này không đi sâu vào vòng lặp thực thi flow, trigger engine hay AI reply; các phần đó thuộc các tài liệu workflow [tiếp nhận tin nhắn](inbound-messages.md), [thực thi flow](flow-runtime.md), [AI trả lời](ai-replies.md) và [trigger và webhook](triggers-and-webhooks.md).

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Builder: messages | Server action và API tạo tin gửi tay (kèm media, reply, flow, products) | `apps/builder/src/features/messages/actions/create-message.action.ts`, `apps/builder/src/features/messages/api/private.ts`, `apps/builder/src/features/messages/api/public.ts` |
| Builder: broadcasts, sequences | Form, action và public API tạo/schedule/stop/resume broadcast; quản lý sequence và enrollment | `apps/builder/src/features/broadcasts/api/public.ts`, `apps/builder/src/features/broadcasts/actions/`, `apps/builder/src/features/sequences/api/public.ts`, `apps/builder/src/features/contact-sequences/api/public.ts` |
| Business: message | Tạo outgoing, media/attachment, resend, ghi lỗi gửi | `packages/business/src/message/create-outgoing.ts`, `packages/business/src/message/resend-outgoing.ts` |
| Business: broadcast | Chuyển trạng thái, dựng audience, lưu ledger lặp lịch, dừng khi kênh bị chặn | `packages/business/src/broadcast/service.ts`, `packages/business/src/broadcast/recurrence.service.ts`, `packages/business/src/broadcast/recurrence-ledger.ts`, `packages/business/src/broadcast/status-reason.ts` |
| Business: contact-sequence, sequence | Enrollment, unsubscribe, tính lại lịch contact khi sửa bước | `packages/business/src/contact-sequence/service.ts`, `packages/business/src/sequence/contact-schedule.ts`, `packages/business/src/sequence/service.ts` |
| `chat` worker | Gửi qua kênh cho inbox, flow step và template; quota, blocked owner, reconcile lỗi | `apps/worker/src/chat/worker.ts`, `apps/worker/src/chat/handlers/send-message.ts`, `apps/worker/src/chat/handlers/send-flow-step.ts`, `apps/worker/src/chat/handlers/send-whatsapp-template.ts`, `apps/worker/src/chat/handlers/send-messenger-template.ts` |
| `integration` worker | Thực thi `sendFlow` và `sendSequenceFlow`; tiếp nhận `messageStatus` | `apps/worker/src/integration/worker.ts`, `apps/worker/src/integration/handlers/sequence-flow.ts`, `apps/worker/src/integration/handlers/flow.ts`, `apps/worker/src/integration/handlers/message-status.ts` |
| `schedule` worker | Cron broadcast: enqueue, prepare, send, reconcile, finalize; cron và materialize broadcast lặp lại | `apps/worker/src/schedule/worker.ts`, `apps/worker/src/schedule/handlers/` |
| Sequence scheduler workers | Producer quét bucket, consumer claim dispatch và thêm job gửi; reconcile/cleanup/retention | `apps/worker/src/sequence-scheduler/worker-producer.ts`, `apps/worker/src/sequence-scheduler/worker-consumer.ts`, `apps/worker/src/sequence-scheduler/worker.ts` |
| `notification` worker | Gửi push Expo, resolve người nhận, prune token | `apps/worker/src/notification/worker.ts`, `apps/worker/src/notification/handlers/send-push.ts`, `apps/worker/src/notification/lib/deliver-push.ts` |
| Package sequence-scheduler, scheduler | Tạo/advance dispatch, ZSET bucket và Redlock | `packages/sequence-scheduler/src/enroll-contact.ts`, `packages/sequence-scheduler/src/advance-enrollment.ts`, `packages/sequence-scheduler/src/dispatch-manager.ts`, `packages/scheduler/src/scheduler-client.ts` |
| Queue config | Queue, priority, job-wait timeout, kết nối Redis theo nhóm | `packages/worker-config/src/queues/`, `packages/worker-config/src/lib/connection.ts`, `packages/worker-config/src/lib/job-wait.ts` |
| Gate và quota | Chặn workspace đóng băng, quota bot của owner, ledger sử dụng theo workspace | `packages/business/src/workspace-lifecycle/with-blocked-owner-guard.ts`, `apps/worker/src/lib/is-bot-message-quota-reached.ts`, `packages/business/src/quota-enforcement/service.ts`, `packages/business/src/workspace-bot-message-usage/service.ts` |
| Analytics và sự kiện giao nhận | Ghi delivered/seen/failed cho broadcast, sequence; cộng quota khi bot gửi | `packages/analytics/src/services/broadcast-analytics.service.ts`, `packages/analytics/src/services/sequence-analytics.service.ts`, `apps/worker/src/events/message/listener.ts`, `apps/worker/src/events/analytics/message.ts` |
| Database | Lưu broadcast, người nhận, lịch lặp, enrollment, dispatch, message | `packages/database/src/schema/broadcast.ts`, `contact-on-broadcast.ts`, `broadcast-recurrence.ts`, `broadcast-recurrence-occurrence.ts`, `contact-on-sequence.ts`, `sequence-dispatch.ts` |
| Integrations kênh | Thực hiện lệnh gửi thật tới nhà cung cấp | `integrations/*` |

## Luồng chính

### 1. Agent gửi thủ công từ inbox

```mermaid
sequenceDiagram
  autonumber
  actor Agent as Agent trong Inbox
  participant API as Builder action hoặc API
  participant MS as messageService.createOutgoing
  participant DB as PostgreSQL
  participant RT as Realtime
  participant CH as chat queue
  participant CW as chat worker
  participant INT as Integration kênh
  Agent->>API: Gửi văn bản, media hoặc flow
  API->>MS: createOutgoing
  MS->>DB: Message outgoing và Attachment
  MS->>RT: messageCreated kèm clientId
  MS->>CH: sendChannelMessage
  CH->>CW: job sendChannelMessage
  CW->>CW: Kiểm tra workspace đóng băng và quota bot
  CW->>INT: runChannelHandler message sendMessage
  INT-->>CW: provider messageIds
  CW->>DB: Lưu sourceId, xoá sendError cũ
  CW->>RT: Xác nhận gửi bằng messageFailed với error rỗng
  CW-->>CH: Hoàn tất job
  INT--xCW: Provider từ chối
  CW->>DB: Ghi sendError ở lần thất bại cuối
  CW->>RT: messageFailed kèm lỗi
```

1. **Tạo tin và ghi dữ liệu.** Builder action hoặc API (kể cả public API `messages.create` và API gửi tin của contact) gọi `messageService.createOutgoing`. Hàm này kiểm tra flow đích tồn tại, chuẩn bị products, upload file từ thiết bị hoặc copy file Media Library vào thư mục `public/space/{workspaceId}/conversations/{conversationId}` để attachment không phụ thuộc file gốc, rồi tạo `Message` loại `outgoing` cùng các `Attachment` và cập nhật tracking của `ContactInbox`. Với reply bình luận công khai/riêng, đích có thể là hội thoại DM của contact. `senderType` là `user` khi có thành viên workspace gửi và `api` khi gọi bằng token.
2. **Phát realtime và đẩy job.** `createOutgoing` phát `messageCreated` kèm `clientId` để composer ghép tin tạm với tin thật, rồi thêm job `sendChannelMessage` vào `chat` (không đặt `jobId`) và, với tin text do agent nhập, thêm `checkOutboundAutomatedResponse`. Nếu bước thêm job thất bại, message đã tạo được đánh dấu chưa gửi và lỗi được trả cho caller. Khi payload là `flowId`, `createOutgoing` thêm `sendFlow` vào `integration` với `sendFrom: "inbox"` thay vì `sendChannelMessage`; vòng lặp flow thuộc [thực thi flow](flow-runtime.md).
3. **Gate ở `chat` worker.** Worker resolve workspace và bỏ qua job nếu workspace đang đóng băng. Với job bot (hoặc `sendChannelMessage` có `senderType: "bot"`), worker kiểm tra quota owner qua `isBotMessageQuotaReached`; nếu đã chạm trần, job không gửi, `sendError` được ghi là `Bot message limit reached`, realtime `messageFailed` được phát và job kết thúc. Trước khi vào handler, các job gửi không bị ai chờ (`sendChannelMessage`, template gửi từ inbox hoặc broadcast) có thể bị hoãn tối đa 5 lần, khoảng 12 phút, khi tài khoản kênh đang được provider re-onboard.
4. **Gửi qua kênh.** `sendMessageToChannel` kiểm tra thread-control gate, resolve integration của `ContactInbox` rồi chọn handler `message/sendMessage`, `comment/sendComment` hoặc `comment/sendPrivateReply` tùy loại tin. Provider nhận tin là ranh giới thành công: worker lưu `sourceId` của provider, xoá `sendError` cũ nếu job vừa retry thành công, xác nhận cho composer bằng sự kiện realtime `messageFailed` có `error: null` và `clientId` (chỉ với `sendFrom: "inbox"` và không phải bulk), cập nhật `recordOutboundMessageSent`, `recordDeliveredWhenNoReceipts`, `recordServiceSent`, đánh dấu đã đọc nếu đây là tin trực tiếp, tự bỏ chặn contact nếu cần, rồi phát analytics `message:human_sent` hoặc `message:bot_sent` để tính thống kê và quota.
5. **Khi provider từ chối.** Worker chạy `reconcileChannelSendError` trước: lỗi tài khoản bị chặn có thể dừng broadcast, lỗi thread-control hoặc call-permission đã cấp được ghi nhận thành trạng thái cục bộ. Worker phát `message:failed`, ghi `sendError` (với tin từ inbox chỉ ghi ở lần thất bại cuối), settle comment automation nếu có. Lỗi không retry được hoặc lỗi `NETWORK_ERROR` trên Messenger/Instagram (kết quả gửi mơ hồ, retry có thể tạo bình luận trùng) được nuốt để không retry; các lỗi còn lại được ném lại cho BullMQ thử tối đa 2 lần với backoff exponential 5 giây.
6. **Resend và media.** Nút gửi lại gọi `resendOutgoing`: message phải ở trạng thái gửi lỗi, một câu lệnh UPDATE có điều kiện claim trạng thái để hai cú click không cùng enqueue. Media Library được copy sang đường dẫn của hội thoại; ảnh không được kênh hoặc kiểu reply hỗ trợ bị từ chối trước khi tạo row để không mất media.

### 2. Broadcast một lần và broadcast lặp lại

```mermaid
flowchart TD
  A["Tạo mới hoặc schedule draft"] -->|"một lần"| B["scheduled"]
  A -->|"lặp lại"| R0["Template recurring"]
  B --> C["Cron enqueueBroadcast mỗi phút"]
  C --> D["prepareBroadcast"]
  D --> E["Dựng ContactOnBroadcast theo audience"]
  E --> F{"Có recipient nào không"}
  F -->|"không"| G["sent, không gửi gì"]
  F -->|"có"| H["sending"]
  H --> I["sendBroadcast: processBroadcastContacts"]
  I --> J["Thêm job sendFlow hoặc gửi template cho recipient, priority 5"]
  J --> K["markContactSentIfSending"]
  K --> L{"Còn recipient chưa bàn giao"}
  L -->|"có"| M["reconcileBroadcasts mỗi phút"]
  M --> I
  L -->|"hết"| N["markHandoffCompleted"]
  N --> O["finalizeBroadcasts mỗi phút"]
  O --> P{"Đủ kết quả hoặc hết grace 10 phút"}
  P -->|"chưa"| O
  P -->|"rồi"| Q["sent hoặc failed nếu toàn bộ recipient lỗi"]
  H -.->|"stopSending hoặc kênh bị chặn"| R["cancelled"]
  R -.->|"resumeSending"| M
  R0 --> R1["Cron enqueueRecurringBroadcasts mỗi phút"]
  R1 --> R2["materializeRecurringBroadcasts"]
  R2 --> R3["Child run scheduled tại occurrenceAt"]
  R3 --> C
```

1. **Lên lịch.** `create` tạo thẳng `scheduled` khi không lưu nháp, hoặc `draft` rồi `scheduleDraft` chuyển `scheduled` (một lần) hay `recurring` (khi có rule và `schedulesType: "recurring"`). Plan policy của cloud có thể áp trần tốc độ và số broadcast đồng thời cho tài khoản trial; page không có flow lẫn template bị loại khi lên lịch.
2. **Tìm broadcast đến hạn.** Cron `enqueueBroadcast` chạy mỗi phút, đọc các broadcast `scheduled` có `schedulesAt` không muộn hơn đầu phút hiện tại rồi thêm job `prepareBroadcast` với `jobId` cố định `schedule-prepare-broadcast-{broadcastId}`. Job được `removeOnComplete`/`removeOnFail` để lần tick sau không bị chính job id cũ chặn.
3. **Dựng audience.** `prepareBroadcast` đi theo `ContactInbox` khớp filter của broadcast. Mặc định chỉ nhận contact đã có hội thoại DM (conversation có `sourceId` rỗng); nếu filter có điều kiện **Last interaction** thì điều kiện DM được bỏ và contact chưa có DM sẽ được tạo DM khi prepare. Một số subaction giới hạn tương tác trong 24 giờ gần nhất. Mỗi contact được ghi một dòng `ContactOnBroadcast` cho mỗi broadcast, dù contact có nhiều inbox; `insertRecipients` dùng `onConflictDoNothing` và trả về số dòng thực sự thêm. Không có recipient nào thì broadcast chuyển thẳng `sent`.
4. **Chuyển sang `sending`.** Nếu có recipient, `promoteAfterPrepare` cập nhật có điều kiện `scheduled` và `resumeCount` hiện tại sang `sending`, lưu `contactCount`, rồi thêm `sendBroadcast` (`jobId` `broadcast-send-{broadcastId}`, `attempts: 1`). `resumeCount` là epoch chống một prepare cũ (sau `moveToDraft`) ghi đè lịch mới.
5. **Bàn giao theo lô.** `sendBroadcast` gọi `processBroadcastContacts`. Mỗi broadcast lấy lease `broadcast:{id}:dispatch-window` bằng SET NX PX 55 giây để hai lần bàn giao cách nhau ít nhất 55 giây; kích thước lô là `sendRatePerMinute` (mặc định 500, tối đa 1000, trial có trần riêng). Với mỗi recipient chưa `sent` và chưa `failedAt`, worker kiểm tra page có flow/template tương ứng (thiếu thì `markContactFailed` kèm `errorContent`). Recipient hợp lệ được thêm một job vào `integration` (`sendFlow` với `initialBroadcastDispatch: true`) hoặc `chat` (template Messenger/WhatsApp), với `priority: BROADCAST_SEND_PRIORITY` (5) và `jobId` `broadcast-send-contact-{broadcastId}-{contactId}-{flow|template}-r{resumeCount}`. Sau khi thêm job, `markContactSentIfSending` đánh dấu `sent = true` chỉ khi broadcast vẫn đang `sending`. Lô đầy thì chờ tick reconcile; lô cuối thì `markHandoffCompleted`.
6. **Chạy lô kế và chốt trạng thái.** `reconcileBroadcasts` chạy mỗi phút (lock Redis 55 giây) và thêm lại `sendBroadcast` cho mọi broadcast `sending` chưa có `handoffCompletedAt`; đây là cơ chế chạy lô tiếp và phục hồi khi job send lỗi. `finalizeBroadcasts` chạy mỗi phút, đếm recipient có `deliveredAt` hoặc `failedAt`: broadcast chốt khi mọi recipient đã có kết quả, hoặc thiếu không quá 100 recipient và không quá 1%, hoặc đã hết grace 10 phút sau hand-off. Kết quả là `failed` khi tỷ lệ lỗi đạt 100%, còn lại là `sent`; audit `broadcast_sent`/`broadcast_failed` được ghi tại đây.
7. **Broadcast lặp lại.** Template `recurring` chỉ sở hữu lịch, không tự gửi. `BroadcastRecurrence.nextRunAt` là cursor: series chỉ armed khi cursor khác null; `schedulesAt` của template phản chiếu cursor. Cron `enqueueRecurringBroadcasts` mỗi phút quét các series đến hạn, chia lô 100 và thêm job `materializeRecurringBroadcasts` priority 10. Mỗi series được materialize trong một transaction: khoá series, kiểm cursor, ghi ledger cho slot, tạo child `scheduled` với `occurrenceAt`, rồi advance cursor bằng compare-and-set. Child đi tiếp pipeline ở bước 2–6; `enqueueBroadcast` vẫn là đường dự phòng, còn materialize thêm `prepareBroadcast` ngay sau commit.
8. **Stop, resume, move to draft.** `stopSending` chuyển `sending` → `cancelled`; job đã nằm trong queue kiểm tra `findSendableBroadcast` trước khi gửi, bỏ qua và đặt lại recipient để Resume gửi lại (template và lần dispatch đầu của flow) hoặc bỏ qua không reset (các bước sau của flow, nhằm tránh gửi trùng). `resumeSending` chuyển `cancelled` → `sending` (chỉ broadcast đã prepare, `contactCount` khác null), xoá `handoffCompletedAt`, tăng `resumeCount` và xoá `statusReason`. `moveToDraft` chỉ nhận broadcast `scheduled` (hoặc template `recurring`/đang tạm dừng), tăng `resumeCount` và dọn recipient cũ ở nền. Với series, `stopSending` là tạm dừng, `resumeSending` bật lại lịch và không gửi bù các slot đã lỡ.

### 3. Sequence theo lịch

```mermaid
flowchart LR
  S["Nguồn enroll: trigger addSequence, flow step, builder hoặc API"] --> E["ContactOnSequence và SequenceDispatch"]
  E --> Z["ZSET schedule của bucket 0 đến 255"]
  P["Producer poll các bucket được phân công"] --> Z
  P -->|"dispatch đến hạn, Redlock rồi ZREM"| Q["sequenceScheduler queue"]
  Q --> C["Consumer: Redlock theo bucket và dispatch"]
  C -->|"chưa đến giờ"| Z
  C -->|"claim được running"| I["integration.sendSequenceFlow, priority 5"]
  I --> F["sendFlowDirect chạy flow của bước"]
  F --> A["advanceEnrollment"]
  A -->|"còn bước kế"| E
  A -->|"hết bước"| D["Enrollment completed"]
  U["Unsubscribe hoặc xoá enrollment"] -.->|"huỷ dispatch pending và gỡ ZSET"| Z
```

1. **Nguồn enrollment.** Contact vào sequence qua trigger action `addSequence`, flow step subscribe sequence, hoặc builder/API gán sequence cho contact. Trigger action dùng `subscribeContactForTrigger` và cố ý không phát sự kiện `subscribedToSequence` để tránh vòng lặp; builder/API bulk cũng không phát sự kiện khi enroll. Chỉ flow step (`subscribeFromFlow`) phát `subscribedToSequence`; các đường unsubscribe phát `unsubscribedFromSequence`, trừ trigger action. Các trigger action khởi chạy flow (`startAnotherFlow`, `startExternalStep`) thêm `sendFlow` vào `integration` qua `buildSendFlowJob`; luồng trigger và loop protection thuộc [trigger và webhook](triggers-and-webhooks.md).
2. **Tạo enrollment và dispatch.** `enrollContactInSequence` ghi `ContactOnSequence` với unique key `(contactId, sequenceId, workspaceId)` và `onConflictDoNothing`, nên một contact chỉ có một enrollment cho mỗi sequence. Hàm tính `nextStepId`/`nextRunAt` từ bước active đầu tiên, tạo một `SequenceDispatch` cho mỗi `ContactInbox` với bucket được băm từ `workspaceId:contactId`, `idempotencyKey` theo `workspaceId:enrollmentId:stepId:runAt` và thêm dispatch vào ZSET `seq:dispatch:{bucket}:schedule`.
3. **Producer quét bucket.** `SchedulerWorker` chạy cho các bucket được phân công (mặc định đủ 256, hoặc `SCHEDULER_BUCKET_RANGE`), theo chu kỳ `SCHEDULER_TICK_INTERVAL_MS` (mặc định 5 giây). Mỗi tick đọc tối đa 100 dispatch đến hạn từ ZSET `schedule` và `retry`, claim từng dispatch bằng Redlock `seq:dispatch:{bucket}:lock:{dispatchId}` rồi `ZREM`. Danh sách claim được thêm vào `sequenceScheduler` bằng `addBulk` với `jobId` `sequence-{dispatchId}` sau khi đọc lại workspace của các dispatch còn `pending`. Nếu publish lỗi, producer đưa các dispatch về lại ZSET để tick sau thử lại.
4. **Consumer claim và thêm job gửi.** `DispatchConsumer` nhận job, lấy cùng Redlock, đọc dispatch theo trạng thái `pending`. Dispatch chưa đến giờ thì được đưa lại ZSET; dispatch đến giờ được claim trong DB bằng UPDATE có điều kiện `status = 'pending'` nên hai worker không cùng nhận. Nếu step không tồn tại, inactive hoặc chưa gắn flow, consumer đánh dấu dispatch `canceled`, advance enrollment qua bước đó rồi gỡ khỏi ZSET. Ngược lại consumer thêm `integration.sendSequenceFlow` với metadata `{ type: "sequenceSchedule", sequenceStepId, sequenceId, dispatchId, contactInboxId }`; `flowContinuationJobOptions` biến metadata này thành `priority: SEQUENCE_SEND_PRIORITY` (5), job có `attempts: 3`, backoff exponential 5 giây và `jobId` `seq-{dispatchId}-{attempt}`. Nếu bước thêm job lỗi, dispatch được đưa về `pending`.
5. **Gửi step và advance.** `handleSendSequenceFlow` chỉ xử lý dispatch đang `running`. Nếu dispatch đã `completed`, handler dùng `completedAt` làm `sentAt` và không gửi lại; nếu chưa, handler gọi `sendFlowDirect` để chạy flow của step (tìm conversation và các `ContactInbox` rồi `runFlowNode`), đánh dấu dispatch `completed` rồi `advanceEnrollment`. Advance bỏ qua nếu enrollment không còn `active` hoặc `lastStepId` đã là step hiện tại; nếu còn bước kế, nó tính `nextRunAt` từ delay, `specificDateTime` và khung giờ gửi cho phép, tạo dispatch bước kế cho các `ContactInbox` rồi thêm vào ZSET; nếu hết bước, enrollment chuyển `completed`. Cuối cùng dispatch được gỡ khỏi ZSET. Vòng lặp node/step bên trong flow thuộc [thực thi flow](flow-runtime.md).
6. **Lỗi và phục hồi.** Lỗi ở lần thử cuối của `sendSequenceFlow` khiến dispatch `failed` và bị gỡ khỏi lịch; các lần trước đó job được ném lại cho BullMQ thử tiếp. `ReconcileJob` của tiến trình sequence nạp lại dispatch `pending` trong cửa sổ 24 giờ vào ZSET khi khởi động và định kỳ mỗi giờ, dọn dispatch mồ côi mỗi 6 giờ và xoá dispatch đã kết thúc quá 30 ngày mỗi ngày.
7. **Unsubscribe và sửa lịch.** Không có cơ chế tự động dừng sequence khi khách trả lời; việc dừng đến từ `removeSequence` của trigger, flow step unsubscribe, builder hoặc bulk API. Các đường này huỷ dispatch `pending` và gỡ chúng khỏi ZSET; enrollment bị xoá kéo theo dispatch của nó qua khoá ngoại cascade, nên handler không còn dispatch `running` để gửi. Khi sửa delay, thứ tự hoặc trạng thái active của bước, `contact-schedule.ts` tính lại lịch cho các contact bị ảnh hưởng theo từng lô.

### 4. Push notification

```mermaid
sequenceDiagram
  autonumber
  participant IN as integration worker
  participant NQ as notification queue
  participant NW as notification worker
  participant DB as PostgreSQL
  participant EX as Expo Push Service
  IN->>NQ: notifyIncomingMessage cho tin nhắn mới
  NQ->>NW: job notifyIncomingMessage
  NW->>NW: withBlockedOwnerGuard và kill switch EXPO_PUSH_ENABLED
  NW->>DB: Đọc conversation, workspace và thành viên
  NW->>NW: resolveRecipientUserIds và buildNotificationContent
  NW->>DB: deviceTokenService.findByUserIds
  NW->>EX: sendPushNotificationsAsync theo chunk
  EX-->>NW: tickets
  NW->>DB: Xoá token sai định dạng hoặc DeviceNotRegistered
```

1. **Nguồn job.** Tin nhắn vào mới (`isNew && inbound`) trong integration worker thêm `notifyIncomingMessage` với `jobId` `notify-incoming-{messageId}`; lỗi enqueue chỉ được log vì đây là best-effort. Phân công hội thoại thêm `notifyConversationAssigned` khi người được gán khác người gán; đơn mới thêm `notifyNewOrder` với `jobId` `new-order-{orderId}`.
2. **Gate.** Notification worker bọc toàn bộ job trong `withBlockedOwnerGuard`. Nếu `EXPO_PUSH_ENABLED` tắt, `getExpoClient()` trả về null và handler kết thúc mà không gửi gì; job vẫn thành công.
3. **Chọn người nhận và nội dung.** Với hội thoại, `resolveRecipientUserIds` trả về người được gán nếu có; nếu chưa gán thì mọi thành viên workspace. `notifyConversationAssigned` chỉ gửi cho người được gán, còn `excludeUserId` lọc người vừa thao tác khỏi danh sách. Tiêu đề và nội dung được build theo `Workspace.language`.
4. **Gửi và dọn token.** `deliverPushToUsers` lấy device token của những người nhận, xoá token sai định dạng `Expo.isExpoPushToken`, chia message theo chunk rồi gọi Expo. Ticket có `DeviceNotRegistered` bị xoá khỏi DB. Nếu mọi chunk đều throw, hàm throw để BullMQ thử lại; lỗi một phần được cô lập theo chunk.
5. **Chi tiết.** Kiến trúc, biến môi trường, lifecycle `UserDeviceToken` và nội dung localize nằm ở [Push notifications](../../push-notifications.md).

## Nhánh, lỗi và idempotency

### Workspace bị đóng băng (blocked owner)

`withBlockedOwnerGuard` (và `isBlockedWorkspace` dùng nó) xác định workspace đang đóng băng theo ba lý do: `missingWorkspace`, `scheduledForDeletion`, `ownerBlocked`. Khi đó worker trả về không ném lỗi, nên job kết thúc và không retry. Guard được dùng ở `chat`, `integration`, `notification`, `schedule` và consumer sequence. Với `chat` và `integration`, guard chạy trước handler; với notification, nó bọc cả handler. Kết quả là công việc của workspace bị đóng băng bị bỏ im lặng, kể cả event đã nằm sẵn trong hàng đợi.

### Bot message quota

`isBotMessageQuotaReached` đọc workspace, rồi kiểm tra hai metric `botMessages` và `monthlyBotMessages` trên `UserQuota` của owner qua `quotaEnforcementService.isAtLimit`. Nếu workspace hoặc owner không resolve được, hàm fail-open. Quota áp dụng cho các job bot trong `chat`: `sendFlowMessage`, `sendChatMessage`, các loại template và `sendChannelMessage` có `senderType: "bot"`; tin do thành viên (`user`) hoặc public API (`api`) gửi không bị chặn bởi cổng này. Job bị chặn không retry; `recordQuotaSkippedSend` ghi `sendError` cho message đã tồn tại (với `sendChannelMessage`) hoặc settle comment automation nếu flow mang anchor bình luận. Quota được cộng gián tiếp từ sự kiện `message:bot_sent` trong analytics: cập nhật `UserQuota` của owner, `WorkspaceUsage` và ledger `WorkspaceBotMessageUsage`; bước này là best-effort và lỗi được log, không retry. Comment automation còn kiểm tra quota trước khi enqueue DM riêng.

### Kênh bị chặn tài khoản

Chỉ lỗi gửi đồng bộ của một **broadcast** (`metadata.type === "broadcast"`) có `ChannelError.reason` là `ACCOUNT_POLICY_BLOCKED` hoặc `ACCOUNT_SEND_RESTRICTED` mới kích hoạt `reconcileAccountSendBlocked`. Reconciler gom các lỗi cùng inbox trong cửa sổ 2 giây rồi gọi `stopSendingForBlockedAccount`; hàm này, trong một transaction, chuyển mọi broadcast `sending` của page sang `cancelled` kèm `statusReason`, `statusErrorMessage` (tối đa 500 ký tự) và `statusInboxId`, đồng thời tạm dừng series đã có run bị dừng. Kênh phải tự gán reason trong error mapper; tài liệu chi tiết và bảng mã lỗi nằm ở [Broadcasts — who a broadcast reaches](../../broadcasts.md). Lỗi về sau từ webhook trạng thái giao nhận (ví dụ biên nhận WhatsApp) không đi vào đường này; inbox, flow và sequence không bị dừng. Resume hoặc move to draft xoá ba trường lý do; nếu page vẫn bị chặn, tin đầu tiên lỗi và broadcast dừng lại.

### Retry, backoff và dead-letter

Không có hàng đợi dead-letter riêng cho đường gửi. `chat` và `integration` dùng mặc định của `defaultJobOptions`: 2 lần thử, backoff exponential 5 giây; worker mặc định giữ 1000 job hoàn thành và 5000 job lỗi. Một số producer đặt riêng `attempts`/`removeOnFail` và dựa vào cron để phục hồi.

| Tình huống | Cơ chế |
| --- | --- |
| `sendChannelMessage` gặp lỗi không retry được, lỗi đã được reconcile hoặc `NETWORK_ERROR` trên Messenger/Instagram | Ghi lỗi và trả về, không ném lại; không retry để tránh gửi trùng |
| `sendChannelMessage` gặp lỗi retry được | Ném lại cho BullMQ; 2 lần thử, backoff 5 giây; tin từ inbox chỉ ghi `sendError` ở lần cuối |
| Flow step gửi qua `sendFlowMessage` | Lỗi được bắt trong `sendFlowStep`, phát `message:failed` và ghi `sendError`; chat job không retry, lỗi ở mức node do flow runtime xử lý |
| Template Messenger/WhatsApp | Handler có retry/reconcile riêng; job dùng mặc định `chat` (2 lần thử) |
| `sendBroadcast` (bàn giao recipient) | `attempts: 1`, `removeOnFail: true`; `reconcileBroadcasts` chạy mỗi phút và thêm lại job chừng nào `handoffCompletedAt` còn null |
| `prepareBroadcast` | Mặc định 2 lần thử; broadcast vẫn `scheduled` nên tick `enqueueBroadcast` sau thêm lại job |
| `sendSequenceFlow` | `attempts: 3`, backoff exponential 5 giây; lần cuối lỗi đánh dấu dispatch `failed` và gỡ khỏi lịch; lỗi enqueue thì dispatch về `pending` |
| `sequenceScheduler` consumer | Lỗi được ném lại cho BullMQ retry; dispatch còn `pending` được producer hoặc `ReconcileJob` nạp lại |
| `notification` | Mặc định 2 lần thử; chỉ throw khi mọi chunk Expo đều lỗi |

### Ưu tiên hàng đợi

BullMQ chỉ lấy job có priority khi không còn job không priority nào đang chờ; trong nhóm có priority, số nhỏ hơn chạy trước. `flowContinuationJobOptions(metadata)` map loại metadata sang priority cho các job flow trên `integration`: metadata `broadcast` nhận `BROADCAST_SEND_PRIORITY` (5), metadata `sequenceSchedule` nhận `SEQUENCE_SEND_PRIORITY` (5), còn lại không priority. Job chat cho bước gửi của broadcast nhận cùng mức 5 qua `broadcastPriorityOptions` (và template send qua options của `processBroadcastContacts`); job chat cho bước gửi của sequence không được gán priority riêng, chỉ job `integration` của sequence mang priority 5. Replay bình luận bị lỡ dùng `MISSED_COMMENT_REPLAY_PRIORITY` (10), sau broadcast/sequence. Các job bookkeeping (`messageStatus`, `contactMarkAsRead`, `incomingMessageEcho`) đi hàng `low`; các producer bulk trên `low` (mirror attachment/avatar, replay bình luận) dùng `LOW_BULK_PRIORITY` (10) để không chen trước bookkeeping tương tác. Thang ưu tiên đầy đủ và lý do đặt tầng nằm ở [Scaling the messaging substrate](../../scaling-messaging.md).

### Idempotency và chống trùng

- **Gửi tay:** `clientId` để UI/realtime ghép tin tạm với tin thật, không phải khoá idempotency phía server; `chatQueue.add` cho `sendChannelMessage` không đặt `jobId` theo `clientId`. Chống gửi trùng dựa vào claim một lần của `resendOutgoing`, việc không retry lỗi mơ hồ trên Messenger/Instagram và việc dedup echo theo `sourceId`.
- **Broadcast:** `prepareBroadcast`, `sendBroadcast` và từng job recipient có jobId xác định; recipient được ghi bằng `onConflictDoNothing`; `markContactSentIfSending` chỉ đánh dấu khi broadcast còn `sending`; `resumeCount` tạo epoch mới cho jobId sau khi stop/resume; `initialBroadcastDispatch` là dấu hiệu duy nhất để flow reset recipient khi broadcast không còn gửi được. Prepare cũ bị chặn bởi compare-and-set trên `resumeCount`, còn recipient cũ của draft được dọn bởi `purgeDraftBroadcastRecipients`.
- **Broadcast lặp lại:** unique index `(parentBroadcastId, occurrenceAt)` chặn child trùng; ledger được kiểm tra lại trong transaction để một job retry sau khi mất commit-ack trả về quyết định cũ; cursor `nextRunAt` chỉ tiến bằng compare-and-set; job `prepareBroadcast` dùng chung jobId cho mọi producer.
- **Sequence:** `SequenceDispatch` có unique key chống tạo trùng dispatch; Redlock theo bucket+dispatch ngăn hai worker cùng xử lý; claim DB `pending → running` là chốt cuối; `advanceEnrollment` bỏ qua nếu `lastStepId` đã là bước hiện tại; mọi bước ghi trạng thái dispatch đều có điều kiện `status = 'running'`.
- **Push:** jobId xác định theo message, assignment và order (`notify-incoming-{messageId}`, `notify-assigned-{conversationId}-{assignedUserId}`, `new-order-{orderId}`), nên một tin nhắn hay một đơn chỉ sinh một push trong vòng đời job.

### Stop/resume và dọn recipient

`stopSending` chỉ chuyển broadcast đang `sending`; flow job kiểm tra `findSendableBroadcast` ở đầu `runFlowNode`, còn template send kiểm tra trước khi gửi. Nếu broadcast không còn gửi được, job bỏ qua. Với template và lần dispatch đầu của flow (`initialBroadcastDispatch: true`), recipient chưa `failedAt` được đặt lại `sent = false` để Resume gửi lại; với các bước tiếp theo của flow, recipient được giữ nguyên để tránh gửi lại đầu flow (chấp nhận under-delivery hơn là gửi trùng). `resumeSending` tăng `resumeCount`, nên jobId mới không đụng job cũ còn trong cửa sổ giữ 1 giờ của queue. Với series, `stopSending` tạm dừng và `resumeSending` bật lại lịch; các slot đã lỡ trong lúc dừng không được gửi bù.

## Dữ liệu và trạng thái

| Thực thể | Trường và khoá chính | Ý nghĩa |
| --- | --- | --- |
| `Message` | `messageType = "outgoing"`, `senderType` (`user`, `bot`, `api`), `sourceId`, `sendError`, `createdAt` | Tin gửi ra; `sendError` là lỗi gửi cuối; `clientId` chỉ đi kèm job và realtime, không lưu trên row |
| `Attachment` | Gắn `Message`, `originPath` | Media đã upload/copy cho hội thoại |
| `Broadcast` | `status`, `schedulesType`, `schedulesAt`, `occurrenceAt`, `parentBroadcastId`, `contactCount`, `handoffCompletedAt`, `resumeCount`, `sendRatePerMinute`, `statusReason`, `statusErrorMessage`, `statusInboxId`, `deletedAt` | Trạng thái và cấu hình một lần gửi; child run có `parentBroadcastId` và `occurrenceAt` |
| `ContactOnBroadcast` | PK `(broadcastId, contactId)`, `contactInboxId`, `conversationId`, `sent`, `deliveredAt`, `seenAt`, `clickedAt`, `failedAt`, `errorContent` | `sent` là đã bàn giao cho job gửi, không phải đã gửi xong |
| `BroadcastRecurrence` | `nextRunAt` (cursor), rule, `excludeDates` | Series lặp lại; armed khi `nextRunAt` khác null |
| `BroadcastRecurrenceOccurrence` | `outcome` (`created`, `skipped`, `missed`), `reason`, `childBroadcastId`, `localSlot`, `occurrenceAt`, `supersededCount` | Ledger của từng slot, ghi trong cùng transaction với cursor |
| `ContactOnSequence` | unique `(contactId, sequenceId, workspaceId)`, `status` (`active`, `completed`), `currentStep`, `nextStepId`, `lastStepId`, `nextRunAt`, `enrolledAt`, `completedAt` | Enrollment của contact; `status` không dùng cho tạm dừng từng enrollment |
| `SequenceDispatch` | `status` (`pending`, `running`, `completed`, `failed`, `canceled`), `runAtMs`, `bucket`, `attempt`, `idempotencyKey`, `lockedAt`, `lockOwner`, `completedAt`, `deliveredAt`, `seenAt`, `clickedAt`, `failedAt`, `errorContent` | Một lần gửi của một bước cho một `ContactInbox`; `completed` là provider đã nhận |

### Trạng thái broadcast

```mermaid
stateDiagram-v2
  state "Nháp" as draft
  state "Đã lên lịch" as scheduled
  state "Đang gửi" as sending
  state "Đã xong" as sent
  state "Thất bại" as failed
  state "Đã dừng" as cancelled
  state "Chuỗi lặp lại" as recurring
  [*] --> draft: lưu nháp
  [*] --> scheduled: tạo mới không lưu nháp
  draft --> scheduled: scheduleDraft một lần
  draft --> recurring: kích hoạt chuỗi lặp lại
  scheduled --> sending: prepareBroadcast có recipient
  scheduled --> sent: prepareBroadcast không có recipient
  scheduled --> draft: moveToDraft
  sending --> sent: finalizeBroadcasts
  sending --> failed: finalizeBroadcasts khi toàn bộ lỗi
  sending --> cancelled: stopSending
  sending --> cancelled: kênh bị chặn tài khoản
  cancelled --> sending: resumeSending
  recurring --> cancelled: stopSending, tạm dừng
  cancelled --> recurring: resumeSending, bật lại lịch
  recurring --> draft: moveToDraft
  cancelled --> draft: moveToDraft cho series
```

Mỗi child run của một series là một broadcast riêng và đi theo các trạng thái `scheduled → sending → sent | failed | cancelled`; template đứng ở `recurring` hoặc `cancelled` (tạm dừng). `failed` chỉ xảy ra khi toàn bộ recipient lỗi; reset trạng thái về `draft` chỉ áp dụng cho broadcast một lần đang `scheduled` và cho template series.

### Ghi nhận trạng thái giao nhận

| Tín hiệu | Đường đi | Ảnh hưởng |
| --- | --- | --- |
| Provider đã nhận lệnh gửi | `message:sent` do handler flow step hoặc template phát | Analytics đặt `deliveredAt` cho broadcast/sequence (trừ WhatsApp, chờ biên nhận); `SequenceDispatch` chuyển `completed` khi `sendSequenceFlow` xong |
| Biên nhận delivered từ kênh | Webhook → `integration.messageStatus` → `message:delivered` | Analytics đặt `deliveredAt`; contact ghi `lastDeliveredAt` |
| Biên nhận read từ kênh | `messageStatus` → `message:seen` | Analytics đặt `seenAt`; hội thoại được đánh dấu đã đọc |
| Gửi lỗi hoặc failed từ kênh | `message:failed` do worker phát, hoặc `messageStatus` với trạng thái `failed` | Analytics đặt `failedAt` và `errorContent`; Error Logs ghi lỗi kênh; lỗi đồng bộ broadcast có thể dừng cả broadcast |
| Đọc/click của khách trên dispatch | Analytics sequence | Cập nhật `seenAt`, `clickedAt` trên `SequenceDispatch` và thống kê theo bước |

`messageStatus` thường đi hàng `low` để không chèn trước tin trả lời khách; ngoại lệ là trạng thái có thể tiếp tục một flow (ví dụ nút Delivered/Failed của WhatsApp template) được giữ trên `integration` với `continuesFlow: true`. Với broadcast, `ContactOnBroadcast.sent` chỉ nói recipient đã được bàn giao; trạng thái cuối được `finalizeBroadcasts` quyết định từ `deliveredAt`/`failedAt`. Chi tiết `messageStatus` và luồng echo nằm trong [tiếp nhận tin nhắn](inbound-messages.md).

## Ghi chú vận hành

- **Hàng đợi và kết nối.** `chat`, `integration`, `low`, `notification` nằm trên Redis queue nóng (`REDIS_QUEUE_URL`); `schedule` thuộc nhóm bulk (`REDIS_QUEUE_BULK_URL` nếu có); `sequenceScheduler` luôn dùng `REDIS_SEQUENCE_URL` qua `sequenceConnections`. Cấu hình, cách tách nóng/bulk và công thức sizing nằm ở [Scaling the messaging substrate](../../scaling-messaging.md).
- **Tham số worker.** `CHAT_WORKER_CONCURRENCY` (mặc định 5) là trần song song của mọi tin gửi ra; `INTEGRATION_WORKER_CONCURRENCY` (mặc định 10) là số slot chạy flow/bước; `NOTIFICATION_WORKER_CONCURRENCY` (mặc định 10). Flow step giữ slot `integration` trong lúc chờ `chat` xong, tối đa `CHAT_JOB_WAIT_TIMEOUT_MS` (mặc định 120 giây). Tăng integration mà không tăng chat và `DATABASE_POOL_MAX` chỉ dời điểm nghẽn.
- **Quan sát.** Integration worker log `Queue depth` mỗi 60 giây cho `integration`, `chat`, `low` với các bộ đếm `waiting`, `prioritized`, `delayed`, `active`. `prioritized` nhiều là broadcast/sequence đang chờ sau live traffic; `waiting` nhiều trên `chat` nghĩa là cần tăng `CHAT_WORKER_CONCURRENCY`. Với broadcast, theo dõi job `sendBroadcast` bị kẹt (`sending` không có `handoffCompletedAt`), job `prepareBroadcast` lỗi và chỉ số `oldestDueAgeMs` của cron lặp lịch.
- **Broadcast và vận hành.** Một broadcast giữ trạng thái `sending` cho tới khi `finalizeBroadcasts` chốt, nên việc resend có thể bị trễ so với lúc bàn giao xong; audit `broadcast_sent` phát từ `schedule:finalizeBroadcasts`. Broadcast lặp lại có các giới hạn: backfill tối đa 5000 slot, tối đa 366 ngày loại trừ, batch materialize 100 series với 10 series song song và tick ngừng thêm khi có từ 2000 batch đang chờ/retry. Khi backlog vượt 500 slot, slot cũ gộp thành một dòng `supersededCount`; run kẹt quá 30 phút bị đánh dấu Stalled. Chi tiết và các lưu ý triển khai nằm ở [Recurring broadcasts](../../recurring-broadcasts.md).
- **Triển khai.** Với hành vi stop/resume/move to draft của broadcast, thứ tự bắt buộc là migration → worker → builder; nên drain hoặc tạm dừng driver `sendBroadcast` trong cửa sổ đổi binary. Với broadcast lặp lại, thứ tự là migration → worker → builder. Với việc chuyển `messageStatus`/echo sang hàng `low`, worker phải lên trước builder; rollback thì builder trước worker. Các bước migration, kiểm tra sau triển khai và các khác biệt hành vi đã chấp nhận nằm ở [Runbook triển khai broadcast status actions](../../deploy/2026-09-broadcast-actions-runbook.md).
- **Quota và kế hoạch.** Quota bot là của owner (`UserQuota`), ledger `WorkspaceBotMessageUsage` chỉ để đối soát theo workspace; khi owner chạm trần giữa lúc broadcast/sequence đang chạy, các job bot còn lại bị bỏ và đánh dấu `Bot message limit reached`. Tin của agent người và API không tiêu quota bot. Plan policy cloud có thể hạ tốc độ gửi của broadcast trial và giới hạn số broadcast đang hoạt động.
- **Kênh bị chặn và tài khoản re-onboard.** Chỉ lỗi đồng bộ mới dừng broadcast; biên nhận lỗi về sau không dừng. Với tài khoản đang re-onboard, các job gửi không bị chờ có thể bị hoãn tối đa 5 lần (khoảng 12 phút) trước khi được thử gửi; flow step và `sendChatMessage` không dùng cơ chế hoãn này.
- **Kill switch push.** `EXPO_PUSH_ENABLED` (mặc định `true`) tắt gửi push mà không làm job lỗi; `EXPO_ACCESS_TOKEN` chỉ cần khi bật enhanced push security. Xem [Push notifications](../../push-notifications.md).

## Nguồn và tài liệu liên quan

Tài liệu chuyên sâu:

- [Broadcasts — who a broadcast reaches](../../broadcasts.md): audience mặc định theo DM, **Last interaction**, move to draft, tự dừng khi tài khoản kênh bị chặn.
- [Recurring broadcasts](../../recurring-broadcasts.md): rule lặp, ledger, catch-up, ngày bỏ qua, thứ tự khoá, capacity, API.
- [Push notifications](../../push-notifications.md): kiến trúc Expo, lifecycle `UserDeviceToken`, resolve người nhận, biến môi trường.
- [Scaling the messaging substrate](../../scaling-messaging.md): topology Redis, priority ladder trên `integration`, `low`, worker modes, sizing.
- [Runbook triển khai broadcast status actions](../../deploy/2026-09-broadcast-actions-runbook.md): thứ tự migration, worker/builder, giám sát sau triển khai.
- [Trigger sequence actions and loop protection](../../trigger-actions.md): `addSequence`/`removeSequence`, loop protection.
- [Flows](../../flows.md): cấu trúc flow, node và step mà broadcast/sequence gọi tới.
- [Auto-reply to unanswered messages](../../auto-reply-unreplied.md): sweep định kỳ enqueue lại automated-response job, không phải một đường gửi riêng.
- [Kiến trúc hệ thống](../architecture.md) và [Bản đồ workflow](README.md).
- Workflow liên quan trong cùng thư mục: [tiếp nhận tin nhắn](inbound-messages.md), [thực thi flow](flow-runtime.md), [AI trả lời](ai-replies.md), [trigger và webhook](triggers-and-webhooks.md).

Mã nguồn chính:

- Gửi tay: [create-outgoing.ts](../../../packages/business/src/message/create-outgoing.ts), [resend-outgoing.ts](../../../packages/business/src/message/resend-outgoing.ts), [chat/worker.ts](../../../apps/worker/src/chat/worker.ts), [send-message.ts](../../../apps/worker/src/chat/handlers/send-message.ts), [retry.ts](../../../apps/worker/src/chat/utils/retry.ts), [connection-send-gate.ts](../../../apps/worker/src/chat/utils/connection-send-gate.ts).
- Broadcast: [broadcast/service.ts](../../../packages/business/src/broadcast/service.ts), [recurrence.service.ts](../../../packages/business/src/broadcast/recurrence.service.ts), [recurrence-ledger.ts](../../../packages/business/src/broadcast/recurrence-ledger.ts), [status-reason.ts](../../../packages/business/src/broadcast/status-reason.ts), [enqueue-broadcast.ts](../../../apps/worker/src/schedule/handlers/enqueue-broadcast.ts), [prepare-broadcast.ts](../../../apps/worker/src/schedule/handlers/prepare-broadcast.ts), [process-broadcast-contacts.ts](../../../apps/worker/src/schedule/handlers/process-broadcast-contacts.ts), [reconcile-broadcasts.ts](../../../apps/worker/src/schedule/handlers/reconcile-broadcasts.ts), [finalize-broadcasts.ts](../../../apps/worker/src/schedule/handlers/finalize-broadcasts.ts), [enqueue-recurring-broadcasts.ts](../../../apps/worker/src/schedule/handlers/enqueue-recurring-broadcasts.ts), [materialize-recurring-broadcasts.ts](../../../apps/worker/src/schedule/handlers/materialize-recurring-broadcasts.ts), [account-send-blocked.ts](../../../apps/worker/src/chat/handlers/account-send-blocked.ts), [broadcast-sendable-guard.ts](../../../apps/worker/src/chat/utils/broadcast-sendable-guard.ts).
- Sequence: [contact-sequence/service.ts](../../../packages/business/src/contact-sequence/service.ts), [contact-schedule.ts](../../../packages/business/src/sequence/contact-schedule.ts), [enroll-contact.ts](../../../packages/sequence-scheduler/src/enroll-contact.ts), [advance-enrollment.ts](../../../packages/sequence-scheduler/src/advance-enrollment.ts), [dispatch-manager.ts](../../../packages/sequence-scheduler/src/dispatch-manager.ts), [worker-producer.ts](../../../apps/worker/src/sequence-scheduler/worker-producer.ts), [worker-consumer.ts](../../../apps/worker/src/sequence-scheduler/worker-consumer.ts), [worker.ts](../../../apps/worker/src/sequence-scheduler/worker.ts), [sequence-flow.ts](../../../apps/worker/src/integration/handlers/sequence-flow.ts), [send-flow-direct.ts](../../../apps/worker/src/integration/handlers/send-flow-direct.ts), [scheduler-client.ts](../../../packages/scheduler/src/scheduler-client.ts).
- Push: [notification/worker.ts](../../../apps/worker/src/notification/worker.ts), [send-push.ts](../../../apps/worker/src/notification/handlers/send-push.ts), [deliver-push.ts](../../../apps/worker/src/notification/lib/deliver-push.ts), [expo.ts](../../../apps/worker/src/notification/lib/expo.ts).
- Queue, gate và thống kê: [worker-config/queues](../../../packages/worker-config/src/queues/), [connection.ts](../../../packages/worker-config/src/lib/connection.ts), [job-wait.ts](../../../packages/worker-config/src/lib/job-wait.ts), [is-bot-message-quota-reached.ts](../../../apps/worker/src/lib/is-bot-message-quota-reached.ts), [with-blocked-owner-guard.ts](../../../packages/business/src/workspace-lifecycle/with-blocked-owner-guard.ts), [quota-enforcement/service.ts](../../../packages/business/src/quota-enforcement/service.ts), [broadcast-analytics.service.ts](../../../packages/analytics/src/services/broadcast-analytics.service.ts), [sequence-analytics.service.ts](../../../packages/analytics/src/services/sequence-analytics.service.ts), [message/listener.ts](../../../apps/worker/src/events/message/listener.ts), [analytics/message.ts](../../../apps/worker/src/events/analytics/message.ts), [message-status.ts](../../../apps/worker/src/integration/handlers/message-status.ts).
