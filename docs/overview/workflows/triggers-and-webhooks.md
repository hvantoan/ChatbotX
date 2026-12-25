# Trigger, sự kiện nghiệp vụ và webhook

InboxOS phản ứng với sự kiện theo ba cơ chế khác nhau: **trigger engine** chạy hành động bên trong InboxOS khi sự kiện nghiệp vụ xảy ra, **outbound webhook** (tính năng *Webhook*) gửi HTTP POST JSON ra hệ thống ngoài, và **inbound webhook** nhận POST JSON từ hệ thống ngoài để tìm/tạo liên hệ rồi chạy hành động. Trang này mô tả đường đi của cả ba, hai nguồn thời gian (datetime) và các điểm bàn giao; quy tắc chi tiết nằm ở tài liệu chuyên sâu được dẫn ở cuối trang.

Các sự kiện ở đây là **sự kiện nghiệp vụ** phát qua `@inboxos.io/events` (`event-dispatcher` → `TriggerEventEmitter`/`WebhookEventEmitter`), không phải event bus analytics/realtime (`@inboxos.io/event-bus`, Redis Streams).

## Tóm tắt

| Khía cạnh | Trigger engine | Outbound webhook (*Webhook*) | Inbound webhook |
| --- | --- | --- | --- |
| Nguồn kích hoạt | Sự kiện nghiệp vụ `emit*` (42 loại), hoặc condition thời gian do scanner quét | Cùng sự kiện nghiệp vụ (42 loại) + `dateTimeBasedTrigger`; chỉ nhận sự kiện trong ngữ cảnh webhook, hoặc nhóm event context-free (đơn hàng/giỏ hàng cửa hàng, pipeline) | Hệ thống ngoài `POST /api/hooks/{token}` |
| Cấu hình | `Trigger` + `Condition` + `actions`; tối đa 50 trigger/workspace | `Webhook` (URL) + `Condition`; tối đa 100 webhook/workspace | `InboundWebhook`: `inboxResolution`, `identifiers`, `fieldMappings`, `actions`; tối đa 100/workspace |
| Kết quả | Hành động trong InboxOS: flow, sequence, tag, custom field, hội thoại, CAPI/Google Ads/Google Sheets, pipeline | HTTP POST JSON tới mọi URL khớp điều kiện | Tìm/tạo contact, ghi field, chạy action giới hạn |
| Hàng đợi / worker | `trigger` (nhóm bulk, concurrency 100) | `webhook` (nhóm bulk, concurrency mặc định 50) | `default` (nhóm bulk, concurrency mặc định 5) |
| Lưu vết | `TriggerContactHistory`, `TriggerStat`; `TriggerExecution` cho datetime | Không có bảng log giao hàng, chỉ log ứng dụng; `WebhookExecution` cho datetime | `InboundWebhookRequest` (log yêu cầu, giữ 30 ngày) |
| Chống trùng / vòng lặp | Cache active + action non-emitting + trigger worker context + circuit breaker 20 lần/60 giây | Không có idempotency key phía nhận; chỉ retry lỗi kết nối | `Idempotency-Key`, outbox + claim/lease/checkpoint, cron retry |

Ba điều cần phân biệt ngay:

- **Outbound webhook không phải một `TriggerAction`.** `triggerActions` không có giá trị `webhook`; *Webhook* là entity riêng (`Webhook` + `Condition` + URL), có emitter, cache, queue và worker riêng, chạy song song với trigger engine.
- **Inbound webhook không phải webhook kênh.** Webhook kênh nằm ở `/integrations/*` và có xác thực của provider; inbound webhook nằm ở `/api/hooks/{token}` và chính token `iwh_...` trong URL là credential.
- **Datetime trigger và datetime webhook không đi qua `event-dispatcher`.** Chúng do scanner chạy định kỳ trong `schedule` worker tạo ra.

```mermaid
flowchart LR
  SVC["Service / handler nghiệp vụ"] -->|"emit*"| DISP["event-dispatcher"]
  DISP -->|"TriggerEventEmitter"| TQ[("trigger queue")]
  DISP -->|"WebhookEventEmitter"| WQ[("webhook queue")]
  TQ --> TW["trigger worker"]
  WQ --> WW["webhook worker"]
  TW -->|"action"| ACT["Hành động trong InboxOS"]
  WW -->|"HTTP POST JSON"| EXT["Endpoint hệ thống ngoài"]
  EXT2["Hệ thống ngoài"] -->|"POST /api/hooks/{token}"| HOOK["Builder route"]
  HOOK -->|"lưu outbox"| OUT[("InboundWebhookRequest")]
  OUT -->|"job"| DW["default worker"]
  DW -->|"tìm/tạo contact, ghi field, action"| ACT
  CRON["schedule worker quét mỗi phút"] -->|"datetime trigger: action trực tiếp"| ACT
  CRON -->|"datetime webhook: enqueue"| WQ
```

### Loại sự kiện

Enum `triggerEventTypes` có 43 giá trị, chia nhóm như sau. 42 giá trị đến từ emitter (`EMITTED_EVENT_TYPES`); `dateTimeBasedTrigger` do scanner tạo. Matcher chỉ xét sự kiện nằm trong registry (`matchableConditionTypesFor`); danh sách đầy đủ và điều kiện của từng loại nằm ở [`packages/database/src/partials/trigger.ts`](../../../packages/database/src/partials/trigger.ts) và [`event-type-registry.ts`](../../../packages/events/src/event-type-registry.ts).

| Nhóm | Event type | Ghi chú |
| --- | --- | --- |
| Liên hệ, tag, field | `newContact`, `tagApplied`, `tagRemoved`, `customFieldValueChanged`, `contactInfoUpdated`, `contactUnsubscribedFormBroadcast`, `contactReferredANewContact`, `contactReferredExistingContact`, `contactBlockedBot`, `contactUnblockedBot` | Gắn/bỏ tag, đổi field, đổi thông tin liên hệ, hủy broadcast, giới thiệu, block/unblock bot (Telegram). |
| Hội thoại | `conversationTransferredToHuman`, `conversationTransferredToBot`, `archived`, `followUp`, `conversationAssigned`, `conversationUnassigned` | Sự kiện hội thoại; `Condition` không ghim thêm source. |
| Sequence | `subscribedToSequence`, `unsubscribedFromSequence` | Chỉ flow step và một số đường enrollment mới phát; trigger action không phát (xem loop protection). |
| Cuộc gọi | `incomingCall`, `missedAudioCall`, `callEnded`, `callRecorded`, `callTranscribed` | Metadata cuộc gọi (callId, bản ghi, transcript…). |
| Thương mại | `newOrder`, `orderAccepted`, `orderShipped`, `orderConcluded`, `orderCancelled`, `orderPaid`, `orderRefunded`, `productOrdered`, `productAddedToCart`, `productRemovedFromCart`, `categoryAddedToCart`, `cartAbandoned`, `shoppingCartSent`, `userAskedAboutProduct` | Đơn hàng, giỏ hàng, sản phẩm; một số event lọc theo sản phẩm/danh mục trong evaluator. |
| Pipeline | `pipelineItemCreated`, `pipelineItemMovedToStage`, `pipelineItemValueChanged`, `pipelineItemStatusChanged`, `pipelineItemPriorityChanged` | `sourceId` là pipeline id; condition có thể ghim pipeline/stage. |
| Thời gian | `dateTimeBasedTrigger` | Sinh bởi scanner; không nằm trong `EMITTED_EVENT_TYPES`. |

### Hành động

Enum `triggerActions` có 19 giá trị; `TRIGGER_ACTION_HANDLERS` ánh xạ một-một và `satisfies Record<TriggerAction, …>` khiến giá trị mới chưa có handler là lỗi biên dịch. Nhóm flow và sequence được phân tích sâu ở [flow-runtime.md](flow-runtime.md) và [outbound-campaigns.md](outbound-campaigns.md).

| Nhóm | Action | Hành vi chính |
| --- | --- | --- |
| Flow | `startAnotherFlow`, `startExternalStep` | Kiểm tra flow active (và node đích đã publish với `startExternalStep`), rồi enqueue `sendFlow` vào `integration`. Trigger không gắn `jobId` cho job con; inbound webhook gắn `jobId` xác định để retry không chạy flow lần nữa. |
| Sequence | `addSequence`, `removeSequence` | Gọi `contactSequenceService.subscribeContactForTrigger`/`unsubscribeContactForTrigger`; 1–50 sequence id mỗi action; không phát sự kiện sequence; idempotent. |
| Tag | `addTag`, `removeTag` | Gắn/bỏ tag qua đường `...ForTrigger` (không phát `tagApplied`/`tagRemoved`); gắn tag mới sinh job sync kênh và đánh giá ads conversion, bỏ tag sinh job gỡ sync kênh. |
| Custom field | `setCustomField`, `clearCustomField` | Dùng chung `applyCustomFieldOperation` với flow step (`O01`–`O12`, công thức, biến `{{...}}`); `clear` xoá giá trị. |
| Hội thoại | `archiveConversation`, `unarchiveConversation`, `assignConversation`, `unassignConversation`, `disableBot`, `enableBot`, `transferConversationToHuman` | Sửa trạng thái hội thoại; scope nhớ lại hội thoại bị xoá để action sau đọc trạng thái mới. `transferConversationToHuman` tắt bot, và handler hiện chỉ ghi log khi `notifyAdmins` được bật. |
| Tích hợp ngoài | `sendMetaCapiEvent`, `sendGoogleAdsConversion`, `runGoogleSheet` | Chỉ chạy khi `source.kind === "trigger"`. CAPI dedupe theo source key gắn trigger; Google Ads dedupe theo `occurrenceKey` khi `dedupMode = "event"`; Google Sheets gọi lại thao tác ghi/đọc bảng khi replay. |
| Pipeline | `pipeline` | Chỉ chạy khi `source.kind === "trigger"`; dùng chung runner với flow step, actor là trigger; `addToPipeline`/`addComment` dedupe theo occurrence key. |

Inbound webhook chỉ được dùng một tập con: `startAnotherFlow`, `addTag`, `removeTag`, `setCustomField`, `clearCustomField`, `transferConversationToHuman` (xem phần D).

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| `@inboxos.io/events` | `event-dispatcher` nhận `emit*` và fan-out hai emitter; `TriggerEventEmitter`/`WebhookEventEmitter` kiểm tra cache/ngữ cảnh rồi xếp queue; cache active; registry event type; context AsyncLocalStorage | `packages/events/src/event-dispatcher.ts`, `packages/events/src/trigger/emitter.ts`, `packages/events/src/webhook/emitter.ts`, `packages/events/src/event-type-registry.ts`, `packages/events/src/base-cache.ts`, `packages/events/src/trigger/cache.ts`, `packages/events/src/webhook/cache.ts`, `packages/events/src/trigger/context.ts`, `packages/events/src/webhook/context.ts` |
| Business — trigger | CRUD trigger/condition, kiểm tra tham chiếu action khi lưu, cập nhật cache, `listActiveWithConditions`, circuit breaker, ghi history/stats/execution | `packages/business/src/trigger/service.ts`, `packages/business/src/trigger/constants.ts`, `packages/business/src/trigger/fail-open-circuit.ts` |
| Business — webhook | CRUD webhook/condition, chặn URL nội bộ (SSRF), danh sách webhook active, cache | `packages/business/src/webhook/service.ts` |
| Business — inbound webhook | Cấu hình, token cache, outbox (record/claim/checkpoint/complete/release), áp payload, chọn inbox, tìm/tạo contact, ghi field | `packages/business/src/inbound-webhook/` |
| Database | Schema, repository, partial và giới hạn dùng chung | `packages/database/src/partials/trigger.ts`, `packages/database/src/partials/inbound-webhook.ts`, `packages/database/src/schema/trigger.ts`, `packages/database/src/schema/webhook.ts`, `packages/database/src/schema/inbound-webhook.ts`, `packages/database/src/schema/inbound-webhook-request.ts` |
| Worker config | Định nghĩa queue và payload job `trigger`, `webhook`, `default` | `packages/worker-config/src/queues/trigger/index.ts`, `packages/worker-config/src/queues/webhook/index.ts`, `packages/worker-config/src/queues/default/index.ts` |
| Trigger worker | Nhận job `evaluateTriggers` (concurrency 100), matcher, condition evaluator, executor, action executor và handler | `apps/worker/src/trigger/worker.ts`, `apps/worker/src/trigger/services/` |
| Webhook worker | Nhận job `evaluateWebhooks`, matcher, payload builder, executor HTTP | `apps/worker/src/webhook/worker.ts`, `apps/worker/src/webhook/services/` |
| Default worker | Nhận job `processInboundWebhookRequest`, claim outbox và chạy contact/action | `apps/worker/src/default/handlers/process-inbound-webhook-request.ts`, `apps/worker/src/default/worker.ts` |
| Schedule worker | Cron quét datetime trigger/webhook, cleanup execution, re-dispatch và purge inbound webhook | `apps/worker/src/schedule/worker.ts`, `apps/worker/src/schedule/handlers/register-schedules.ts`, `apps/worker/src/schedule/handlers/redispatch-inbound-webhook-requests.ts`, `apps/worker/src/schedule/handlers/purge-inbound-webhook-requests.ts` |
| Datetime scanner | Quét trigger/webhook loại thời gian và thực thi hoặc enqueue | `apps/worker/src/trigger/datetime-trigger-scanner.ts`, `apps/worker/src/trigger/services/datetime-trigger-evaluator.ts`, `apps/worker/src/webhook/datetime-webhook-scanner.ts`, `apps/worker/src/webhook/services/datetime-webhook-evaluator.ts`, `apps/worker/src/shared/datetime-sweep.ts` |
| Builder | UI/API trigger, webhook và inbound webhook; route nhận inbound; xử lý request và rate limit | `apps/builder/src/features/triggers/`, `apps/builder/src/features/webhooks/`, `apps/builder/src/features/inbound-webhooks/`, [`route.ts`](<../../../apps/builder/src/app/api/hooks/[token]/route.ts>) |
| Utility | Quy tắc inbox/identity theo kênh, JSONPath, chuẩn hoá giá trị | `packages/utils/src/inbound-webhook-channel.ts`, `packages/utils/src/json-path.ts` |

## Luồng chính

### A. Trigger engine: sự kiện nghiệp vụ → hành động trong InboxOS

```mermaid
flowchart TD
  P["Service / handler nghiệp vụ gọi emit*"] --> D1{"TriggerEventEmitter: đang trong worker context?"}
  D1 -->|"Có"| X1["Bỏ qua sự kiện"]
  D1 -->|"Không"| D2{"Cache có trigger active cho event type và source?"}
  D2 -->|"Không"| X2["Bỏ qua sự kiện"]
  D2 -->|"Có"| Q[("trigger queue: evaluateTriggers")]
  Q --> W["trigger worker: concurrency 100"]
  W --> D3{"Workspace bị đóng băng?"}
  D3 -->|"Có"| X3["Kết thúc job, không retry"]
  D3 -->|"Không"| M["TriggerMatcherService: active trigger + condition"]
  M --> D4{"Event matchable, có condition cùng loại và cùng source?"}
  D4 -->|"Không"| X4["Không trigger nào chạy"]
  D4 -->|"Có"| C["ConditionEvaluator: mọi condition cùng loại phải khớp"]
  C --> D5{"Trigger khớp?"}
  D5 -->|"Không"| X5["Bỏ qua trigger"]
  D5 -->|"Có"| E["TriggerExecutorService: tryAcquireContactRun"]
  E --> D6{"Vượt 20 lượt trong 60 giây cho trigger và contact?"}
  D6 -->|"Có"| X6["Bỏ qua lượt chạy"]
  D6 -->|"Không"| R["Chạy action tuần tự trong trigger worker context"]
  R --> A["ActionExecutor: handler theo action.type"]
  A --> L["Ghi TriggerContactHistory và TriggerStat"]
```

1. **Phát sự kiện.** Các service trong `packages/business` (và một số handler worker như `received-message`) gọi các hàm `emit*` của `@inboxos.io/events` (`emitContactCreated`, `emitTagApplied`, `emitOrderStatus`, …). `event-dispatcher` gọi cả `TriggerEventEmitter` lẫn `WebhookEventEmitter` qua `Promise.allSettled`; emitter lỗi chỉ ghi log, không làm thất bại thao tác nghiệp vụ đã phát sự kiện.
2. **Lọc tại nguồn.** `TriggerEventEmitter` bỏ qua nếu đang trong trigger worker context (`isWorkerContext()` — AsyncLocalStorage do `TriggerExecutorService` đặt) để action không tự kích hoạt lại trigger. Nếu không, nó hỏi `hasActiveTriggers(workspaceId, [eventType], sourceId)` từ cache. Cache `trigger:cache:{workspaceId}` là map `eventType → sourceId[]` (`*` khi condition không ghim source); TTL Redis 3.600 giây, bản RAM 5 giây; cache được dựng lại khi thiếu và làm mới khi tạo/sửa/xoá trigger hoặc cài/gỡ template. Với event nhóm catalog (`EVALUATOR_FILTERED_EVENT_TYPES`), chỉ cần có một condition active cùng loại là cache cho qua để evaluator tự lọc sản phẩm.
3. **Xếp hàng.** Emitter đẩy job `evaluateTriggers` vào `trigger` queue với `{ workspaceId, contactId, eventType, eventData, timestamp, channelOriginated }`; `removeOnComplete: true`, giữ 100 job lỗi. Job không có `jobId` riêng nên dùng mặc định BullMQ (`attempts: 2`, backoff exponential 5 giây). `channelOriginated` được chốt tại thời điểm phát sự kiện (`webhookChannelOrigin() === "channel"`).
4. **Worker trigger.** `apps/worker/src/trigger/worker.ts` chạy concurrency 100. Workspace đang đóng băng (`isBlockedWorkspace`: owner bị chặn hoặc workspace chờ xoá) làm job kết thúc ngay, không retry. Job có `eventData.source === "worker"` (nếu có) cũng bị bỏ qua. Worker lấy `contactInboxId` và `decisionFlowOrigin` từ metadata, rồi chạy các trigger khớp; nếu sự kiện gốc là channel-originated, toàn bộ lượt chạy nằm trong ngữ cảnh webhook (`runWithWebhookExecutionContext`) để sự kiện do action phát ra vẫn tới outbound webhook. Mỗi trigger chạy độc lập qua `Promise.allSettled`.
5. **Matcher.** `TriggerMatcherService.findMatchingTriggers` gọi `matchableConditionTypesFor(eventType)` (trả về `[eventType]` nếu event thuộc `EMITTED_EVENT_TYPES` hoặc `dateTimeBasedTrigger`, ngược lại dừng). Nó tải mọi trigger active kèm condition, giữ trigger có ít nhất một condition cùng loại và `conditionListensToSource` khớp (event không có `sourceId` đi tới mọi condition; condition ghim source chỉ khớp đúng source; condition pipeline không ghim khớp mọi pipeline), rồi tải workspace và chấm từng trigger. Khi chấm, chỉ condition cùng loại event được xét và **tất cả** condition cùng loại phải trả `true` thì trigger mới khớp; condition khác loại bị bỏ qua cho event này.
6. **Chấm condition.** `ConditionEvaluator` xử lý: tag/custom field/contact info ghim theo `sourceId`; custom field so sánh giá trị mới (hoặc giá trị hiện tại của contact) bằng bộ toán tử (so sánh, khoảng, chứa, rỗng/không rỗng, ngày giờ…); pipeline ghim pipeline và stage đích; sản phẩm/danh mục theo metadata event; các event hội thoại, sequence, cuộc gọi, đơn hàng mà bản thân việc event xảy ra là đủ điều kiện; `dateTimeBasedTrigger` được chấm riêng khi đi qua matcher. Event không khớp nhánh nào trả `false`.
7. **Chạy action.** `TriggerExecutorService.execute` gọi `triggerService.tryAcquireContactRun`; bị từ chối thì kết thúc lượt chạy (không chạy action, không ghi history/stats). Nếu được phép, nó đặt trigger worker context rồi chạy action **tuần tự** theo thứ tự đã lưu; mỗi action nhận `occurrenceKey = trigger:{jobId}:{jobTimestamp}:{triggerId}:{index}`. Lỗi của một action được log và bỏ qua để action sau vẫn chạy. `ActionExecutor` cần contact có hội thoại (`findLatestCreatedByContact`); không có thì trả `noConversation`; nó memoize hội thoại/contact inbox trong một lượt chạy, tra handler từ `TRIGGER_ACTION_HANDLERS` và gọi handler (handler tự gọi service nghiệp vụ; xem bảng hành động ở trên).
8. **Ghi nhận.** Sau khi chạy hết action, executor ghi một dòng `TriggerContactHistory` và upsert `TriggerStat` theo ngày (đếm theo lượt chạy). Lỗi ở bước ghi nhận chỉ được log và **không** ném lại để BullMQ không chạy lại các action phần lớn không idempotent. Nếu worker chết giữa chừng hoặc có lỗi bất ngờ ngoài vòng lặp action, job có thể được BullMQ chạy lại và action có thể chạy lại — xem replay caveat dưới đây.

### B. Outbound webhook: sự kiện → HTTP POST tới hệ thống ngoài

Tính năng *Webhook* là một entity độc lập: người dùng tạo `Webhook` (tên, URL, active) và gắn `Condition` cùng bộ event/condition với trigger; một event khớp **ít nhất một** condition thì webhook được gửi đúng một lần (OR). Webhook **không** nằm trong `triggerActions`, không chạy action của trigger, không ghi history/stats.

```mermaid
sequenceDiagram
  participant S as Service / handler
  participant WE as WebhookEventEmitter
  participant Q as webhook queue
  participant W as webhook worker
  participant M as WebhookMatcherService
  participant P as Payload builder
  participant X as WebhookExecutor
  participant E as Endpoint hệ thống ngoài

  S->>WE: emit(event, contact, metadata)
  WE->>WE: kiểm tra ngữ cảnh webhook hoặc event commerce/pipeline
  WE->>WE: hasActiveWebhooks theo event type và source
  WE->>Q: add evaluateWebhooks
  Q->>W: job evaluateWebhooks
  W->>W: bỏ qua workspace đóng băng
  W->>M: findAndExecuteWebhooks(event)
  M->>M: tải webhook active, lọc condition theo loại và source
  M->>M: chấm điều kiện: một condition khớp là đủ
  M->>P: buildWebhookPayload(event) một lần cho cả fan-out
  P-->>M: payload
  par Fan-out song song
    M->>X: execute(webhook A, payload)
    X->>E: POST JSON, timeout 30 giây
    E-->>X: phản hồi
    X->>X: lỗi kết nối thì thử lại, tối đa 3 lần
  and
    M->>X: execute(webhook B, payload)
    X->>E: POST JSON, timeout 30 giây
    E-->>X: phản hồi
    X->>X: lỗi kết nối thì thử lại, tối đa 3 lần
  end
  Note over M,X: Sau khi đã bắt đầu gửi, lỗi một endpoint chỉ được log, job không thất bại và không gửi lại các endpoint khác
```

1. **Cấu hình.** Webhook gồm URL và ít nhất một condition; condition dùng chung bộ event type và `ConditionEvaluator` với trigger (kể cả `dateTimeBasedTrigger` qua scanner). Builder tạo bản ghi trước (URL rỗng), rồi form sửa URL và condition; public API `POST /v1/webhooks` gọi `register`, bắt buộc URL hợp lệ và condition. Mọi lần đặt URL đều đi qua `assertPublicUrl` (chặn địa chỉ nội bộ/SSRF) và mỗi lần gửi kiểm tra lại URL. Giới hạn 100 webhook/workspace; cache `webhook:active:{workspaceId}` (Redis 3.600 giây, RAM 60 giây) được làm mới khi tạo/sửa/xoá/kích hoạt webhook.
2. **Phát sự kiện.** `WebhookEventEmitter` chỉ nhận event khi có ngữ cảnh webhook (`isWebhookContext()`) **hoặc** event thuộc `CONTEXT_FREE_EVENT_TYPE_SET` (các event `newOrder`/`orderAccepted`/`orderShipped`/`orderConcluded`/`orderCancelled`/`orderPaid`/`orderRefunded`, `productOrdered`, `productAddedToCart`, `productRemovedFromCart`, `categoryAddedToCart`, `cartAbandoned` và 5 event pipeline). Nhờ vậy, event tag/field/hội thoại chỉ tới webhook khi được phát từ job channel-originated (tin nhắn vào, bình luận, postback/quick reply, automated response, AI agent, trigger action của một event channel-originated…) hoặc nơi chủ động đặt ngữ cảnh webhook; nhóm event context-free tới webhook bất kể ai khởi tạo. Nếu không có webhook active khớp event/source trong cache, emitter bỏ qua. Ngược lại, nó đẩy `evaluateWebhooks` vào `webhook` queue (`removeOnComplete: true`, giữ 100 job lỗi).
3. **Webhook worker và matcher.** Worker bỏ qua workspace đóng băng; concurrency lấy từ `WEBHOOK_WORKER_CONCURRENCY` (mặc định 50). `WebhookMatcherService` tải webhook active kèm condition, lọc theo event type/source, rồi chấm: với event do scanner tạo (`SCANNER_VERIFIED_EVENT_TYPES`), condition khớp theo loại + `sourceId` mà không chấm lại thời gian; với event thường, **một** condition cùng loại khớp là webhook khớp (OR, ngược với AND của trigger). Lỗi khi chấm condition của một webhook được log và bỏ qua webhook đó, không ném lỗi job (tránh retry gửi trùng các webhook đã nhận).
4. **Dựng payload một lần.** `buildWebhookPayload` tạo payload chung cho cả fan-out: `event`, `contact_id`, `timestamp` và các trường snake_case theo từng event (một số event đọc thêm DB: tên tag, contact và custom field, sản phẩm…). Payload được dựng **trước** lần gửi đầu tiên; nếu dựng lỗi, job thất bại và BullMQ thử lại (lúc này chưa gửi gì nên không có nguy cơ trùng).
5. **Fan-out và gửi.** Các webhook khớp được gửi song song (`Promise.allSettled`); lỗi của một webhook được bắt và log tại đây để một endpoint xấu không làm job thất bại và kéo theo retry gửi lại các endpoint khác. `WebhookExecutor` POST JSON (`Content-Type: application/json`, `User-Agent: AhaChat-Webhook/1.0`, timeout 30 giây); chỉ lỗi kết nối (`ECONNREFUSED`, `ENOTFOUND`, `ECONNRESET`, `ENETUNREACH`, `EHOSTUNREACH`) mới được thử lại, tối đa 3 lần với delay 1 giây rồi 2 giây; phản hồi non-2xx, timeout hoặc lỗi khác được log rồi dừng, không thử lại.
6. **Lưu vết.** Không có bảng log giao hàng cho outbound webhook; chỉ log ứng dụng (id webhook, URL, status/attempt). Bảng `WebhookExecution` chỉ phục vụ chống chạy lặp cho datetime webhook và được dọn theo hạn 90 ngày.

### C. Nguồn thời gian: scanner cho datetime trigger và datetime webhook

Condition `dateTimeBasedTrigger` gắn với một custom field kiểu ngày/giờ và mốc thời gian (`before`, `after` theo phút/giờ/ngày, hoặc `atTheDayOf` theo giờ trong ngày). Vì không có sự kiện nghiệp vụ nào phát khi đồng hồ tới hạn, `schedule` worker quét định kỳ. Chi tiết tính mốc và dung sai nằm ở [`datetime-calculator.ts`](../../../apps/worker/src/trigger/utils/datetime-calculator.ts).

```mermaid
flowchart TD
  C1["Cron evaluateTriggers: mỗi phút"] --> S1["scanDateTimeTriggers trong schedule worker"]
  S1 --> T1["Trigger active có condition dateTimeBasedTrigger"]
  T1 --> T2["Quét custom field của contact theo trang"]
  T2 --> T3{"Mọi condition thời gian khớp và chưa có TriggerExecution?"}
  T3 -->|"Không"| N1["Bỏ qua"]
  T3 -->|"Có"| T4["Redis lock, chạy action tuần tự trong schedule worker"]
  T4 --> T5["Ghi TriggerExecution và cache trigger:executed"]
  C2["Cron cleanupTriggers: 03:00"] --> D1["Xoá TriggerExecution cũ hơn 90 ngày"]
  C3["Cron evaluateDateTimeWebhooks: mỗi phút"] --> S2["scanDateTimeWebhooks trong schedule worker"]
  S2 --> W1["Webhook active có condition dateTimeBasedTrigger"]
  W1 --> W2["Quét custom field của contact theo trang"]
  W2 --> W3{"Một condition thời gian khớp và chưa có WebhookExecution?"}
  W3 -->|"Không"| N2["Bỏ qua"]
  W3 -->|"Có"| W4["Enqueue webhook queue: evaluateWebhooks"]
  W4 --> W5["Ghi WebhookExecution và cache webhook:executed"]
  C4["Cron cleanupWebhookExecutions: 04:00"] --> D2["Xoá WebhookExecution cũ hơn 90 ngày"]
```

1. **Lịch chạy.** `register-schedules` đặt `evaluateTriggers` chạy mỗi phút (`* * * * *`), `cleanupTriggers` lúc 03:00, `evaluateDateTimeWebhooks` mỗi phút, `cleanupWebhookExecutions` lúc 04:00. Tên job `evaluateTriggers` trong `schedule` queue chỉ chạy scanner datetime; trigger theo sự kiện đi qua `trigger` queue.
2. **Quét datetime trigger.** `evaluateDateTimeTriggers` đọc các trigger active có condition `dateTimeBasedTrigger` theo trang 100 trigger (tối đa 10.000 trigger mỗi lần quét, vượt thì log cảnh báo), gom các custom field mà condition tham chiếu, rồi quét giá trị custom field của contact theo trang 1.000. Mỗi condition dùng timezone ghi trên condition (nếu có), không thì timezone workspace. Trigger chỉ khớp khi **mọi** condition thời gian đều đúng. Cặp `(trigger, contact)` đã có trong `TriggerExecution` hoặc cache Redis `trigger:executed:{triggerId}:{contactId}` bị bỏ qua. Trước khi chạy, scanner lấy lock Redis `trigger:lock:{triggerId}:{contactId}` (30 giây, `NX`) và kiểm tra cache lần nữa.
3. **Thực thi datetime trigger.** Action chạy **trực tiếp trong schedule worker** qua `ActionExecutor` (không qua `trigger` queue, không qua `TriggerMatcherService`), tuần tự, với `occurrenceKey = datetime:{triggerId}:{contactId}:{index}:{occurrence}`; `occurrence` là digest của các giá trị ngày giờ đã lên lịch, nên lần quét lại do crash dùng cùng key cho các action có dedup. Sau khi chạy action, scanner ghi `TriggerExecution` (`onConflictDoNothing`) và cache Redis 90 ngày. Không dùng circuit breaker và không ghi `TriggerContactHistory`/`TriggerStat`.
4. **Quét datetime webhook.** `evaluateDateTimeWebhooks` làm tương tự với webhook active có condition `dateTimeBasedTrigger` (tối đa 10.000 webhook mỗi lần quét); chỉ cần **một** condition khớp (giống OR của webhook). Khi khớp, scanner lấy lock `webhook:lock:{webhookId}:{contactId}` rồi enqueue `evaluateWebhooks` với `eventType: "dateTimeBasedTrigger"` và `eventData: { sourceId: customFieldId }`, sau đó ghi `WebhookExecution` và cache Redis `webhook:executed:{webhookId}:{contactId}`. Nếu enqueue lỗi, scanner log cảnh báo và không đánh dấu, lần quét sau thử lại. Webhook worker nhận event này, matcher khớp condition theo loại + `sourceId` mà không chấm lại thời gian (tránh làm mất một-lần), payload có `event: "datetime_based_trigger"` cùng `sourceId`.
5. **Dọn execution.** `cleanupTriggers` xoá `TriggerExecution` cũ hơn 90 ngày; `cleanupWebhookExecutions` xoá `WebhookExecution` cũ hơn 90 ngày. Cache Redis tương ứng có TTL 90 ngày.

### D. Inbound webhook: POST từ hệ thống ngoài → outbox → contact và hành động

Builder: **Tools → Inbound Webhooks** (`/space/{workspaceId}/inbound-webhooks`, quyền `superAdmin`); public API `inboundWebhooks.*` và `inboundWebhookChannels.list` (scope `integrations`). Quy tắc đầy đủ về định danh contact, chọn inbox, field mapping và mã lỗi nằm ở [docs/inbound-webhooks.md](../../inbound-webhooks.md).

```mermaid
sequenceDiagram
  participant EXT as Hệ thống ngoài
  participant R as Builder route /api/hooks
  participant DB as PostgreSQL
  participant Q as default queue
  participant W as default worker
  participant S as business + ActionExecutor

  EXT->>R: POST /api/hooks/{token} + JSON (Idempotency-Key tuỳ chọn)
  R->>R: kiểm tra dạng token, rate limit, body tối đa 256 KiB
  R->>DB: findByToken (cache 10 giây), kiểm tra workspace và cấu hình
  R->>DB: insert InboundWebhookRequest (received) và tăng requestCount
  alt Idempotency-Key trùng
    R-->>EXT: 200 accepted duplicate
  else Đã lưu
    R->>Q: enqueue processInboundWebhookRequest, jobId theo requestId
    R-->>EXT: 202 accepted và requestId
  end
  Q->>W: job processInboundWebhookRequest
  W->>DB: claim received thành processing, claimToken, lease 15 phút
  W->>S: chọn inbox, tìm/tạo contact, ghi field nếu chưa có checkpoint
  W->>DB: checkpoint inbox, contact, contactInbox, fieldErrors
  loop Từng action chưa xong
    W->>S: ActionExecutor.execute(action)
    W->>DB: checkpoint actionResults
  end
  W->>DB: complete: processed, completedWithErrors, skipped hoặc failed
```

```mermaid
stateDiagram-v2
  [*] --> received: POST hợp lệ, đã lưu outbox
  received --> processing: worker claim
  processing --> processing: checkpoint, gia hạn lease
  processing --> processed: mọi thứ thành công
  processing --> completedWithErrors: có fieldError hoặc action lỗi/bỏ qua
  processing --> skipped: không áp dụng được, có skipReason
  processing --> failed: lỗi nghiệp vụ hoặc hết lượt claim
  processing --> received: lỗi hạ tầng, trả lại outbox
  received --> received: cron re-dispatch, jobId xác định
  received --> failed: quá 24 giờ, abandoned
  received --> skipped: owner bị chặn, đóng workspaceBlocked
```

1. **Cấu hình và token.** `InboundWebhook` lưu `inboxResolution` (một inbox cụ thể, hoặc `payload` gồm channel + loại định danh + JSONPath), `identifiers` (1–4 trong `channelUserId`, `phone`, `email`, `fullName`), `fieldMappings` (JSONPath → trường hệ thống hoặc custom field), `actions` (tối đa 10) và `sampleJson`. Bản ghi mới là bản nháp chưa active; kích hoạt yêu cầu cấu hình đủ inbox, ít nhất một identifier và ít nhất một field mapping (builder và service dùng chung `listInboundWebhookStructuralIssues`). Token `iwh_` + 43 ký tự ngẫu nhiên là credential, không có chữ ký; token được lưu thô để chủ sở hữu xem lại link, không trả trong `list` và không trả cho API token `read_only`; regenerate đổi token và URL cũ hết hiệu lực trong tối đa 10 giây (cache `inbound-webhooks:intake:{sha256(token)}`, TTL 10 giây, có tag theo webhook để invalidation).
2. **Nhận request (builder route).** `POST /api/hooks/{token}` nằm dưới `/api` (public route, không cần session). Các cổng theo thứ tự: dạng token (`iwh_` + 32–64 ký tự) sai → 404; pre-auth rate limit theo IP (300/10 giây; IP không xác định dùng bucket chung 1.500/10 giây) → 429 kèm `Retry-After`; đọc body có cắt ở 256 KiB → 413; tra token (cache 10 giây) → 404; workspace freeze (`ownerBlocked` → 403, lý do khác như chờ xoá → 410); webhook phải `active` và đã cấu hình inbox → nếu không 403 `WEBHOOK_INACTIVE`; per-webhook rate limit 600/10 giây → 429; body phải là object/array JSON lưu được vào PostgreSQL → 400 `INVALID_JSON`; `Idempotency-Key` dài quá 255 ký tự → 400. Token, URL và payload không bao giờ được ghi log.
3. **Ghi outbox.** `inboundWebhookService.recordRequest` chèn `InboundWebhookRequest` trạng thái `received` và tăng `requestCount` trong cùng transaction; `Idempotency-Key` trùng (unique theo `(inboundWebhookId, idempotencyKey)`) trả 200 `{ accepted: true, duplicate: true }` và không tạo bản ghi. Không có key thì mọi delivery đều là một event mới, kể cả body giống hệt. Route trả 202 `{ accepted: true, requestId }` sau khi lưu; enqueue job `processInboundWebhookRequest` vào `default` queue với `jobId` xác định theo `requestId` (`inbound-webhook-request-{requestId}`); nếu enqueue lỗi, route vẫn trả 202 vì hàng đợi đã nằm trong outbox và cron re-dispatch sẽ xử lý.
4. **Worker claim và áp payload.** `default` worker (mặc định 5 slot) nhận job; nếu owner bị chặn, `skipBlockedInboundWebhookRequest` claim rồi đóng request `skipped` với `skipReason: "workspaceBlocked"`. Ngược lại worker gọi `claimRequest`: một câu UPDATE chuyển `received` (hoặc `processing` đã hết lease 15 phút) sang `processing`, sinh `claimToken`, đặt `claimedAt`, tăng `attempts`; ai claim được thì sở hữu, người khác nhận `null` và dừng. Mọi ghi vào bản ghi request sau đó (checkpoint, release, complete) đều bị fence bởi `claimToken`; checkpoint gia hạn lease. Worker tải webhook (`findOrFail`); webhook đã bị tắt → `skipped` với `webhookInactive`. Nếu request đã có target/inbox/contactInbox/actionResults từ lần trước và contact vẫn còn gắn inbox đó, worker bỏ qua bước áp payload; nếu chưa, gọi `applyInboundWebhookPayload`: chọn inbox (`inbox` theo id hoặc `payload` theo kênh + định danh), trích các identity và field mapping, tìm hoặc tạo contact trên inbox đó, ghi field mapping. Kết quả `skipped` được đóng với `skipReason` tương ứng; thành công thì checkpoint `{ inboxId, contactId, contactInboxId, fieldErrors }`.
5. **Chạy action.** Các action đã xong (cùng `index` và cùng `type` với action hiện tại của webhook) được bỏ qua; action còn lại chạy theo thứ tự qua `ActionExecutor` với `source: { kind: "inboundWebhook", inboundWebhookId }` và `occurrenceKey = inboundWebhook:{requestId}:{index}`. Chỉ tập action cho phép mới được chạy; action không thuộc tập đó bị ghi `skipped` với `unsupportedAction`. Sau **mỗi** action, worker checkpoint `actionResults` (tối đa 3 lần, delay tăng 150 ms × lần); nếu mất claim thì dừng và không ghi nữa. Kết quả action chỉ được tính nếu action ở vị trí đó vẫn cùng `type` (chủ webhook có thể đã sửa action giữa các lần thử).
6. **Hoàn tất.** `processed` khi không có `fieldErrors` và mọi action `succeeded`; `completedWithErrors` khi có field bị từ chối hoặc có action `failed`/`skipped`; `skipped` khi không thể áp dụng payload (`webhookInactive`, `missingInboxIdentifier`, `inboxNotFound`, `inboxAmbiguous`, `inboxDisconnected`, `missingIdentifier`, `contactNotFound`, `contactAmbiguous`, `workspaceBlocked`); `failed` khi lỗi nghiệp vụ (4xx) hoặc lỗi hạ tầng đã chạm trần retry. `errorMessage` được làm sạch và cắt ngắn; `errorCode` là mã lỗi nghiệp vụ hoặc `systemError`/`abandoned`.

#### Chọn inbox, tìm/tạo contact và ghi field

- **Chọn inbox:** `inboxResolution.mode = "inbox"` ghim một inbox id; `mode = "payload"` đọc id inbox của kênh từ `jsonPath` theo quy tắc của kênh (`INBOUND_WEBHOOK_CHANNEL_SPECS`, xem qua `GET /v1/inbound-webhook-channels`). Inbox không tìm thấy, không xác định được do payload thiếu, hoặc đã ngắt kết nối → `skipped` với `inboxNotFound`/`missingInboxIdentifier`/`inboxAmbiguous`/`inboxDisconnected`.
- **Tìm contact:** định danh được giới hạn trong inbox đã chọn và không gộp qua kênh. Thứ tự ưu tiên là `channelUserId`, `phone`, `email`, `fullName`; chỉ **định danh đầu tiên** mà request mang theo (và kênh dùng được) được tra, không fallback sang định danh sau. Tìm thấy thì dùng contact đó và **không** ghi bốn giá trị định danh lên contact. Không tìm thấy thì chỉ tạo mới Contact + ContactInbox + Conversation khi kênh có thể định địa chỉ bằng định danh đó; nếu không, request `skipped` với `contactNotFound`. Có lớp chống tạo trùng (kiểm tra lại identity tạo mới) và lock theo inbox; `fullName` trùng hai contact → `contactAmbiguous`; không có định danh dùng được → `missingIdentifier`.
- **Ghi field:** `fieldMappings` chép giá trị payload (JSONPath dạng `$`) vào trường hệ thống (`first_name`, `last_name`, `full_name`, `email`, `phone`, `gender`) hoặc custom field id; giá trị được chuẩn hoá theo kiểu field, giá trị bị từ chối ghi vào `fieldErrors` của từng field và không chặn các field khác. Nhiều dòng cùng đích thì dòng sau thắng; tên contact mới lấy từ `fullName` rồi phủ các trường tên đã map. `previewMapping` chạy cùng phép trích xuất trên payload mẫu mà không ghi gì.
- **Action:** tập cho phép là `startAnotherFlow`, `addTag`, `removeTag`, `setCustomField`, `clearCustomField`, `transferConversationToHuman`; các action CAPI, Google Ads, Google Sheets và Pipelines vẫn trigger-only vì khoá dedup của chúng gắn với trigger, còn `startExternalStep` không nằm trong allowlist action của inbound webhook. `setCustomField` dùng chung handler nên hỗ trợ đủ `O01`–`O12`, công thức, ngày giờ và biến `{{...}}`.

#### Mã HTTP chính của endpoint inbound

| Status | `code` | Ý nghĩa |
| --- | --- | --- |
| `202` | — | Đã lưu và xếp xử lý bất đồng bộ; body `{ accepted: true, requestId }` |
| `200` | — | Trùng `Idempotency-Key`; không lưu gì mới; body `{ accepted: true, duplicate: true }` |
| `400` | `INVALID_JSON` | Body không phải object/array JSON lưu được (gồm NUL, lone surrogate, lồng quá 64 tầng) |
| `400` | `INVALID_IDEMPOTENCY_KEY` | `Idempotency-Key` dài hơn 255 ký tự |
| `403` | `WEBHOOK_INACTIVE` | Webhook đang tắt hoặc chưa cấu hình đủ |
| `403` | `WORKSPACE_BLOCKED` | Owner của workspace bị chặn |
| `404` | `NOT_FOUND` | Token không tồn tại hoặc sai dạng |
| `405` | — | Method khác `POST` (`Allow: POST`) |
| `410` | `WORKSPACE_UNAVAILABLE` | Workspace đã xoá hoặc đang chờ xoá |
| `413` | `PAYLOAD_TOO_LARGE` | Body lớn hơn 256 KiB |
| `429` | `RATE_LIMITED` | Vượt rate limit, kèm `Retry-After` |
| `500` | `SYSTEM_ERROR` | Lỗi ngoài dự kiến, an toàn để sender thử lại |

Mọi body lỗi có dạng `{ accepted: false, code, message }`; sender nên rẽ nhánh theo `code`, không theo `message`.

## Nhánh, lỗi và idempotency

### Trigger engine

- **Bỏ qua ở nguồn:** đang trong trigger worker context; cache không có trigger active khớp event/source.
- **Bỏ qua ở worker:** workspace đóng băng; job có `eventData.source === "worker"`; event không matchable; không trigger nào khớp; condition sai; vượt circuit breaker; contact không có hội thoại (`noConversation`); action type lạ (`unknownAction`); handler trả `skipped` (ví dụ `noContactInbox`, `flowInactive`, `invalidAction`, `sequenceNotFound`, `invalidFieldOperation:...`, `noGoogleClick`, `configRefused`, `unsupportedSource`). Lỗi một action được log và không chặn các action sau.
- **Lỗi và retry:** lỗi bất ngờ ngoài vòng lặp action làm job thất bại → BullMQ thử lại (mặc định 2 attempts, backoff 5 giây). Lỗi ở bước ghi history/stats không gây retry. Worker chết giữa chừng giữa action và bookkeeping thì job có thể được chạy lại; vì vậy contract replay được ghi ngay trong [`registry.ts`](../../../apps/worker/src/trigger/services/actions/registry.ts):

| Action | Replay / trùng |
| --- | --- |
| `addTag` | Registry xếp vào nhóm không idempotent khi replay (xếp lại job sync); việc gắn tag dùng `onConflictDoNothing` nên không tạo liên kết trùng. |
| `startAnotherFlow`, `startExternalStep` | Trigger không gắn `jobId` cho `sendFlow` nên replay có thể gửi flow lần nữa; inbound webhook có `jobId` xác định nên hấp thụ retry thường gặp. |
| `archiveConversation`, `unarchiveConversation` | Replay ghi lại timestamp lưu trữ. |
| `assignConversation` | Replay chạy lại thao tác gán. |
| `runGoogleSheet` | Replay gửi/ghi bảng lần nữa. |
| `addSequence`, `removeSequence` | Idempotent: enrollment đã có được giữ, thiếu thì no-op. |
| `sendMetaCapiEvent` | Dedupe theo source key gắn trigger. |
| `sendGoogleAdsConversion` | Dedupe theo `occurrenceKey` khi `dedupMode = "event"`; các lý do từ chối cấu hình được ghi log/skip. |
| `setCustomField`, `clearCustomField` | Phép gán thường lặp lại được; phép cộng/trừ/append hoặc công thức đọc giá trị hiện tại không tự idempotent khi replay (cùng lưu ý về at-least-once như [docs/inbound-webhooks.md](../../inbound-webhooks.md)). |
| `pipeline` | `addToPipeline`/`addComment` dedupe theo occurrence key; không có key thì replay có thể thêm lặp. |

### Loop protection

1. **Non-emitting service methods.** Action trigger dùng đường `...ForTrigger`: `addTag`/`removeTag` gọi `attachExistingToContactForTrigger`/`detachFromContactForTrigger` (không phát `tagApplied`/`tagRemoved`), `addSequence`/`removeSequence` gọi `subscribeContactForTrigger`/`unsubscribeContactForTrigger` (không phát `subscribedToSequence`/`unsubscribedFromSequence`). Vì vậy cặp trigger "subscribed to A, add B" và "subscribed to B, add A" không thể tự nối nhau, và action gắn/bỏ tag không phát lại chính sự kiện tag.
2. **Suppression context.** `TriggerExecutorService` đặt `setTriggerExecutionContext({ source: "worker" })`; mọi `emit*` phát ra trong async context đó bị `TriggerEventEmitter` chặn ở `isWorkerContext()`. Đây là lớp chặn chung cho mọi action trigger (kể cả action không có đường non-emitting riêng). Context chỉ sống trong lượt chạy của trigger worker đó: flow step chạy sau trong `integration` worker, `default` worker (inbound webhook), sequence scheduler hay process khác vẫn phát sự kiện bình thường; loop đi qua hàng đợi nhờ lớp 3.
3. **Circuit breaker theo contact.** `triggerService.tryAcquireContactRun` cho một trigger chạy tối đa **20 lần / 60 giây / contact** (`TRIGGER_CONTACT_RUN_LIMIT`, `TRIGGER_CONTACT_RUN_WINDOW_SECONDS`). Bộ đếm là `distributedStore.incrWithWindow("trigger:contact-run:{triggerId}:{contactId}", 60)` trên cache Redis (`REDIS_CACHE_URL`, không có thì `REDIS_URL`), một key tồn tại tối đa một cửa sổ. Lượt thứ 21 trở đi bị bỏ qua trước khi chạy action/ghi nhận; lần từ chối đầu tiên của mỗi cửa sổ ghi log `warn` ("per-contact run limit exceeded"), các lần sau im lặng. Redis lỗi thì fail open: lời gọi bị chặn ở 1 giây, circuit `FailOpenCircuit` mở 5 giây cho từng process, một probe được gửi khi hết backoff.

   **Blind spots đã biết** (chi tiết và bảng memory ở [docs/trigger-actions.md](../../trigger-actions.md)): loop chậm hơn khoảng một chu kỳ/3 giây (wait, delay sequence, gọi mạng chậm) không trip breaker; loop qua hai trigger đếm riêng từng trigger nên có thể chạy gấp đôi giới hạn; burst hợp lệ trên 20 lượt/60 giây cho cùng trigger/contact bị bỏ (chỉ thấy qua log `warn`); khi circuit fail-open đang mở, breaker tắt cho mọi trigger trong process đó.
4. **Datetime trigger** là one-shot theo cặp `(trigger, contact)` và không dùng breaker; nó cũng không chạy trong trigger worker context. Action của datetime trigger chạy trong `schedule` worker (không bị chặn phát sự kiện bởi trigger context), nên nếu action phát event thì các trigger khác vẫn có thể chạy; vòng lặp nếu có vẫn dựa vào breaker của trigger theo sự kiện.
5. **Inbound webhook** chạy trong `default` worker, không đặt trigger worker context. Vì vậy tạo contact mới (sinh `newContact`) hoặc ghi custom field (`setCustomField`/field mapping) có thể phát sự kiện tới trigger engine; các action tag/sequence của webhook vẫn dùng đường non-emitting. Flow do webhook khởi chạy nằm ngoài ngữ cảnh webhook (job `sendFlow` không mang `origin: "channel"`), nên các event nó phát về sau không tới outbound webhook (trừ event commerce/pipeline). Vòng lặp nếu có vẫn được breaker của trigger theo sự kiện giới hạn.

### Outbound webhook

- **Phạm vi nhận sự kiện:** chỉ event trong ngữ cảnh webhook hoặc event context-free (nhóm đơn hàng/giỏ hàng cửa hàng và pipeline). Sự kiện tag/field/hội thoại phát từ thao tác không nằm trong ngữ cảnh webhook bị bỏ qua; ngược lại, action của trigger chạy cho event channel-originated nằm trong ngữ cảnh webhook nên event chúng phát ra vẫn tới webhook.
- **Lỗi trước khi gửi:** dựng payload lỗi → job thất bại, BullMQ thử lại; chưa endpoint nào nhận nên retry an toàn.
- **Lỗi sau khi đã bắt đầu gửi:** lỗi của một webhook được bắt trong fan-out; job không thất bại, nên các endpoint khác không bị gửi lại. Một endpoint có thể nhận trùng nếu worker chết giữa fan-out và job được chạy lại; payload không có delivery id hay idempotency key nên phía nhận nên chống trùng theo nội dung.
- **Retry HTTP:** chỉ lỗi kết nối, tối đa 3 lần (1 giây, 2 giây); non-2xx, timeout 30 giây và lỗi khác không retry. **Không có bảng log giao hàng**; sự cố chỉ thấy qua log ứng dụng.
- **Bảo mật:** URL phải là địa chỉ public theo `assertPublicUrl` khi lưu và ở mỗi lần gửi; request gửi đi không kèm chữ ký/HMAC (chỉ có `Content-Type` và `User-Agent`), nên phía nhận tự bảo vệ endpoint; webhook không ghi history/stats.

### Datetime

- Một lần cho mỗi cặp `(trigger, contact)` hoặc `(webhook, contact)`: đã có bản ghi execution hoặc cache Redis thì lần quét sau bỏ qua; lock 30 giây tránh hai lượt xử lý chồng nhau cho cùng một cặp.
- Trigger datetime không dùng breaker và không ghi history/stats; webhook datetime đi qua `webhook` queue nên vẫn chịu cổng bỏ qua workspace đóng băng của webhook worker.
- Nếu enqueue webhook datetime lỗi, scanner không đánh dấu nên lần quét sau thử lại; nếu action của datetime trigger lỗi, lỗi từng action được log nhưng scanner vẫn ghi execution sau khi vòng lặp action kết thúc.
- Lưu ý theo mã hiện tại: `scanDateTimeTriggers` không gọi `isBlockedWorkspace` (khác trigger worker, webhook worker và default worker); action của datetime trigger chạy trực tiếp trong `schedule` worker.

### Inbound webhook

- **Trùng delivery:** có `Idempotency-Key` thì key trùng luôn là duplicate (unique theo webhook, giữ đến khi request bị purge); không có key thì mọi delivery đều được xử lý, kể cả body giống hệt.
- **At-least-once action:** outbox cho phép resume sau crash; target contact và từng action được checkpoint. Worker chết đúng khoảng giữa side effect của action và checkpoint có thể chạy lại đúng action đó khi phục hồi; flow start dùng `jobId` xác định nên hấp thụ được retry thường gặp. Action append/cộng/trừ hoặc công thức đọc giá trị hiện tại không tự idempotent; checkpoint lỗi được thử 3 lần trước khi attempt thất bại để thu hẹp cửa sổ này.
- **Lỗi hạ tầng và retry:** request lỗi hạ tầng được `releaseRequest` về `received` và job ném lỗi để BullMQ thử lại (2 attempts); cron 5 phút re-dispatch các request `received` quá 2 phút hoặc `processing` quá lease 15 phút. Lỗi nghiệp vụ (4xx) hoặc chạm trần 10 lượt claim (`MAX_CLAIMS_FOR_TRANSIENT_ERRORS`) thì đóng `failed`; quá 24 giờ chưa xong thì cron đóng `failed` với `errorCode: "abandoned"`.
- **Token thay đổi:** cache token 10 giây nên URL vừa regenerate/tắt/xoá vẫn có thể nhận delivery đang bay trong tối đa 10 giây.
- **Chống chạy trùng sau khi sửa cấu hình:** kết quả action cũ chỉ được tính khi action ở cùng vị trí vẫn cùng `type`; target đã checkpoint chỉ được dùng lại nếu contact vẫn còn gắn đúng `contactInbox`. Mất claim (bị worker khác reclaim) thì worker cũ không ghi được nữa.

## Dữ liệu và trạng thái

### Bảng chính

| Bảng / model | Vai trò | Ghi chú |
| --- | --- | --- |
| `Trigger` | Định nghĩa trigger: `name`, `active`, `folderId`, `actions` (jsonb array), `workspaceId` | Unique theo `(workspaceId, name)`; tối đa 50/workspace. |
| `Condition` | Điều kiện dùng chung cho trigger (`triggerId`) và webhook (`webhookId`): `type`, `sourceId`, `operator`, `value` | Một trigger/webhook có nhiều condition; xoá theo cascade. |
| `TriggerContactHistory` | Dấu vết contact đã vào trigger: `triggerId`, `contactId`, `workspaceId`, `firstEnteredAt` | Ghi sau mỗi lượt chạy trigger theo sự kiện. |
| `TriggerStat` | Thống kê ngày: `totalContacts`, `totalExecutions`, `successCount`, `failureCount` | Unique theo `(triggerId, date)`. |
| `TriggerExecution` | Chống chạy lặp cho datetime trigger: `triggerId`, `contactId`, `executedAt` | Xoá bản ghi cũ hơn 90 ngày lúc 03:00. |
| `Webhook` | Định nghĩa outbound webhook: `name`, `url`, `active`, `folderId`, `workspaceId` | Tối đa 100/workspace; URL được kiểm tra public. |
| `WebhookExecution` | Chống chạy lặp cho datetime webhook: unique `(webhookId, contactId)`, `executedAt` | Xoá bản ghi cũ hơn 90 ngày lúc 04:00. |
| `InboundWebhook` | Cấu hình inbound: `name`, `active`, `token` (raw), `inboxResolution`, `identifiers`, `fieldMappings`, `actions`, `sampleJson`, `requestCount` | Token unique; bắt đầu inactive. |
| `InboundWebhookRequest` | Outbox và log yêu cầu inbound: `status`, `claimToken`, `claimedAt`, `attempts`, `payload`, `idempotencyKey`, `clientIp`, `userAgent`, `inboxId`, `contactId`, `contactInboxId`, `fieldErrors`, `actionResults`, `skipReason`, `errorCode`, `errorMessage`, `processedAt` | Unique `(inboundWebhookId, idempotencyKey)` khi key không null; purge sau 30 ngày. |

### Khóa Redis và cache

| Khóa | TTL / cơ chế | Mục đích |
| --- | --- | --- |
| `trigger:cache:{workspaceId}` | Redis 3.600 giây, RAM 5 giây | Map event type → sourceId của condition active; dùng bởi `TriggerEventEmitter`. |
| `trigger:contact-run:{triggerId}:{contactId}` | Cửa sổ cố định 60 giây | Bộ đếm circuit breaker 20 lượt/60 giây; `incrWithWindow`. |
| `trigger:executed:{triggerId}:{contactId}` | 90 ngày | Dấu đã chạy một lần của datetime trigger. |
| `trigger:lock:{triggerId}:{contactId}` | 30 giây, `NX` | Lock quét datetime trigger. |
| `webhook:active:{workspaceId}` | Redis 3.600 giây, RAM 60 giây | Map event type → sourceId của condition active; dùng bởi `WebhookEventEmitter`. |
| `webhook:executed:{webhookId}:{contactId}` | 90 ngày | Dấu đã xử lý một lần của datetime webhook. |
| `webhook:lock:{webhookId}:{contactId}` | 30 giây, `NX` | Lock quét datetime webhook. |
| `inbound-webhooks:intake:{sha256(token)}` | 10 giây, tag `inbound-webhooks:{id}` | Intake của token inbound webhook; không cache cấu hình/sample. |
| Rate limit inbound | Cửa sổ cố định 10 giây | Scope `inbound-webhook-preauth-rate-limit` (theo IP) và `inbound-webhook-rate-limit` (theo webhook id). |

### Hàng đợi và job

| Queue (nhóm) | Job / jobId | Worker (concurrency) | Retry / lưu giữ |
| --- | --- | --- | --- |
| `trigger` (bulk) | `evaluateTriggers`; không có `jobId` riêng | trigger worker (100) | Mặc định 2 attempts, backoff 5 giây; `removeOnComplete: true`, `removeOnFail: 100`. |
| `webhook` (bulk) | `evaluateWebhooks`; không có `jobId` riêng | webhook worker (`WEBHOOK_WORKER_CONCURRENCY`, mặc định 50) | Mặc định 2 attempts; `removeOnComplete: true`, `removeOnFail: 100`. |
| `default` (bulk) | `processInboundWebhookRequest`; `jobId = inbound-webhook-request-{requestId}` | default worker (mặc định 5) | 2 attempts; `removeOnComplete` và `removeOnFail` đều `true` để cron re-enqueue được; trạng thái thật nằm ở outbox. |
| `schedule` (bulk) | `evaluateTriggers` (datetime trigger), `evaluateDateTimeWebhooks`, `cleanupTriggers` (03:00), `cleanupWebhookExecutions` (04:00), `redispatchInboundWebhookRequests` (mỗi 5 phút), `purgeInboundWebhookRequests` (03:30) | schedule worker | Job scheduler lưu trong Redis (BullMQ); không phụ thuộc timer tiến trình. |

### Trạng thái `InboundWebhookRequest`

| Trạng thái | Ý nghĩa |
| --- | --- |
| `received` | Đã lưu outbox, chưa có worker nào xử lý; quá 2 phút được cron re-dispatch. |
| `processing` | Một worker đang sở hữu (`claimToken`); lease 15 phút, được gia hạn bởi checkpoint; hết lease thì cron re-dispatch. |
| `processed` | Contact đã xử lý xong, không field error, mọi action `succeeded`. |
| `completedWithErrors` | Contact đã lưu nhưng có field bị từ chối hoặc action `failed`/`skipped`. |
| `skipped` | Không áp dụng được payload; `skipReason` nằm trong tập `webhookInactive`, `missingInboxIdentifier`, `inboxNotFound`, `inboxAmbiguous`, `inboxDisconnected`, `missingIdentifier`, `contactNotFound`, `contactAmbiguous`, `workspaceBlocked`. |
| `failed` | Lỗi nghiệp vụ (4xx) hoặc lỗi hạ tầng đã chạm trần 10 lượt claim; `errorCode` là mã lỗi hoặc `systemError`; quá 24 giờ thì `errorCode: "abandoned"`. |

## Ghi chú vận hành

- **Hàng đợi và sizing:** `trigger`, `webhook`, `default`, `schedule` nằm trên nhóm bulk (`REDIS_QUEUE_BULK_URL` → `REDIS_QUEUE_URL` → `REDIS_URL`). Trigger worker cố định 100 slot; webhook worker lấy `WEBHOOK_WORKER_CONCURRENCY` (mặc định 50); default worker mặc định 5. Khi tăng concurrency, tăng `DATABASE_POOL_MAX`/`SHARD_POOL_MAX` tương ứng để không vượt `max_connections`. Xem [docs/scaling-messaging.md](../../scaling-messaging.md) và [architecture.md](../architecture.md).
- **Cache active và thay đổi cấu hình:** cache trigger được làm mới khi tạo trigger, sửa conditions/actions, xoá trigger hoặc cài/gỡ template; **không** được làm mới khi chỉ đổi `active` qua `updateSettings`. Theo mã hiện tại, nếu cache vừa được dựng trong lúc trigger đang tắt rồi trigger được bật lại, emitter có thể bỏ qua sự kiện của trigger đó tới khi cache hết TTL (Redis tối đa 3.600 giây; RAM 5 giây) hoặc trigger được sửa/xoá. Trigger bị tắt thì matcher vẫn không chạy vì đọc DB theo `active: true`. Webhook thì `updateSettings` có làm mới cache.
- **Giới hạn cấu hình:** 50 trigger/workspace; 100 webhook/workspace; 100 inbound webhook/workspace; 1–4 identifier, 50 field mapping, 10 action, JSONPath ≤ 500 ký tự, sample JSON ≤ 64 KiB cho inbound; body inbound ≤ 256 KiB; `Idempotency-Key` ≤ 255 ký tự; `addSequence`/`removeSequence` tối đa 50 sequence id. Khi lưu trigger, action **mới** được kiểm tra tham chiếu tới flow/sequence/pipeline/field còn tồn tại trong workspace.
- **Circuit breaker:** cấu hình Redis cache riêng với `maxmemory` và `allkeys-lru` khi tenant lớn; nếu dùng chung instance `noeviction` với queue, đầy bộ nhớ sẽ làm hỏng cả queue. Key breaker sống tối đa một cửa sổ 60 giây; memory theo throughput, không theo kích thước danh bạ. Redis lỗi thì fail open và breaker tạm tắt. Xem bảng memory và blind spots ở [docs/trigger-actions.md](../../trigger-actions.md).
- **Outbound webhook:** không có log giao hàng/statistics; khi điều tra, tìm log theo `webhookId`, `url`, `status`, `attempt`. Phía nhận nên có idempotency riêng vì payload không chứa delivery id. Có thể dùng public API `webhooks.*` để tạo/sửa/bật tắt webhook; URL nội bộ bị từ chối.
- **Datetime:** scanner chạy trên `schedule` worker, giới hạn 10.000 trigger và 10.000 webhook mỗi lần quét (cảnh báo khi vượt), trang custom field 1.000 dòng; execution được giữ 90 ngày. Lưu ý theo mã hiện tại, đường datetime trigger không có cổng `isBlockedWorkspace`; nếu cần chặn workspace đóng băng cho đường này thì cổng đó cần được bổ sung ở scanner/evaluator.
- **Inbound webhook:** token là credential nên che `/api/hooks/*` trong access log của reverse proxy/APM; ứng dụng không log token, URL hay payload. Request log giữ 30 ngày (purge 03:30, theo chunk, có deadline) và có thể chứa dữ liệu cá nhân; public API `getRequest` chỉ trả payload khi `includePayload=true`; IP/User-Agent chỉ lưu để điều tra và bị xoá cùng request. Builder yêu cầu `superAdmin`; public API yêu cầu scope `integrations`.
- **Phân quyền public API:** trigger dùng scope `automation`; webhook và inbound webhook dùng scope `integrations`. Webhook inbound dùng chung bộ action handler với trigger nên logic nghiệp vụ chỉ nằm ở một chỗ.
- **Quan sát:** tìm log "Trigger run skipped: per-contact run limit exceeded" (loop), "Skipping emit from worker context to prevent loop", "Datetime trigger scan completed" / "Datetime webhook scan completed", "Webhook endpoint returned non-2xx response", "Inbound webhook request failed", "Could not enqueue an inbound webhook request; the sweep will", "Closed inbound webhook requests as abandoned". Danh sách job lỗi nằm ở `trigger`/`webhook` queue (giữ 100 job lỗi) và log worker.
- **Bàn giao:** action flow (`startAnotherFlow`, `startExternalStep`) đưa job vào `integration` — xem [flow-runtime.md](flow-runtime.md); sequence và gửi tin — xem [outbound-campaigns.md](outbound-campaigns.md); sự kiện nghiệp vụ phát từ luồng nhận tin — xem [inbound-messages.md](inbound-messages.md); thương mại và pipeline — xem [docs/ecommerce.md](../../ecommerce.md) và [docs/pipelines.md](../../pipelines.md).

## Nguồn và tài liệu liên quan

**Tài liệu chuyên sâu**

- [docs/trigger-actions.md](../../trigger-actions.md) — sequence action, loop protection, circuit breaker, blind spots và vận hành Redis.
- [docs/inbound-webhooks.md](../../inbound-webhooks.md) — endpoint, chọn inbox, định danh và tạo contact, field mapping, action, retry/lease, giới hạn, sender notes.
- [docs/bot-block-trigger-events.md](../../bot-block-trigger-events.md) — event `contactBlockedBot`/`contactUnblockedBot` và ngữ cảnh webhook của nguồn Telegram.
- [docs/ecommerce.md](../../ecommerce.md) — nhóm event đơn hàng/giỏ hàng và payload webhook.
- [docs/pipelines.md](../../pipelines.md) — event pipeline, condition và action `pipeline`.
- [docs/scaling-messaging.md](../../scaling-messaging.md) — nhóm queue, concurrency, sizing và drain.
- [Kiến trúc hệ thống](../architecture.md), [Bản đồ workflow](README.md) và các trang cùng bộ: [inbound-messages.md](inbound-messages.md), [flow-runtime.md](flow-runtime.md), [outbound-campaigns.md](outbound-campaigns.md), [commerce-and-store.md](commerce-and-store.md) (nguồn sự kiện đơn/giỏ hàng), [realtime.md](realtime.md) (đường đẩy sự kiện tới UI).

**Mã nguồn chính**

- Event và emitter: [`event-dispatcher.ts`](../../../packages/events/src/event-dispatcher.ts), [`event-type-registry.ts`](../../../packages/events/src/event-type-registry.ts), [`trigger/emitter.ts`](../../../packages/events/src/trigger/emitter.ts), [`trigger/cache.ts`](../../../packages/events/src/trigger/cache.ts), [`trigger/context.ts`](../../../packages/events/src/trigger/context.ts), [`webhook/emitter.ts`](../../../packages/events/src/webhook/emitter.ts), [`webhook/cache.ts`](../../../packages/events/src/webhook/cache.ts), [`webhook/context.ts`](../../../packages/events/src/webhook/context.ts), [`base-emitter.ts`](../../../packages/events/src/base-emitter.ts), [`base-cache.ts`](../../../packages/events/src/base-cache.ts).
- Trigger worker: [`worker.ts`](../../../apps/worker/src/trigger/worker.ts), [`trigger-matcher.service.ts`](../../../apps/worker/src/trigger/services/trigger-matcher.service.ts), [`condition-evaluator.ts`](../../../apps/worker/src/trigger/services/condition-evaluator.ts), [`trigger-executor.service.ts`](../../../apps/worker/src/trigger/services/trigger-executor.service.ts), [`action-executor.ts`](../../../apps/worker/src/trigger/services/action-executor.ts), [`actions/registry.ts`](../../../apps/worker/src/trigger/services/actions/registry.ts), [`actions/`](../../../apps/worker/src/trigger/services/actions/), [`resolve-action-contact-inbox.ts`](../../../apps/worker/src/trigger/services/resolve-action-contact-inbox.ts).
- Webhook worker: [`worker.ts`](../../../apps/worker/src/webhook/worker.ts), [`webhook-matcher.service.ts`](../../../apps/worker/src/webhook/services/webhook-matcher.service.ts), [`webhook-executor.service.ts`](../../../apps/worker/src/webhook/services/webhook-executor.service.ts), [`webhook-payload.builder.ts`](../../../apps/worker/src/webhook/services/webhook-payload.builder.ts), [`datetime-webhook-scanner.ts`](../../../apps/worker/src/webhook/datetime-webhook-scanner.ts), [`datetime-webhook-evaluator.ts`](../../../apps/worker/src/webhook/services/datetime-webhook-evaluator.ts).
- Datetime trigger: [`datetime-trigger-scanner.ts`](../../../apps/worker/src/trigger/datetime-trigger-scanner.ts), [`datetime-trigger-evaluator.ts`](../../../apps/worker/src/trigger/services/datetime-trigger-evaluator.ts), [`datetime-calculator.ts`](../../../apps/worker/src/trigger/utils/datetime-calculator.ts), [`shared/datetime-sweep.ts`](../../../apps/worker/src/shared/datetime-sweep.ts).
- Business: [`trigger/service.ts`](../../../packages/business/src/trigger/service.ts), [`trigger/constants.ts`](../../../packages/business/src/trigger/constants.ts), [`trigger/fail-open-circuit.ts`](../../../packages/business/src/trigger/fail-open-circuit.ts), [`webhook/service.ts`](../../../packages/business/src/webhook/service.ts), [`inbound-webhook/service.ts`](../../../packages/business/src/inbound-webhook/service.ts), [`apply-payload.ts`](../../../packages/business/src/inbound-webhook/apply-payload.ts), [`resolve-inbox.ts`](../../../packages/business/src/inbound-webhook/resolve-inbox.ts), [`resolve-contact.ts`](../../../packages/business/src/inbound-webhook/resolve-contact.ts).
- Inbound webhook: [`route.ts`](<../../../apps/builder/src/app/api/hooks/[token]/route.ts>), [`handle-inbound-request.ts`](../../../apps/builder/src/features/inbound-webhooks/lib/handle-inbound-request.ts), [`process-inbound-webhook-request.ts`](../../../apps/worker/src/default/handlers/process-inbound-webhook-request.ts), [`redispatch-inbound-webhook-requests.ts`](../../../apps/worker/src/schedule/handlers/redispatch-inbound-webhook-requests.ts), [`purge-inbound-webhook-requests.ts`](../../../apps/worker/src/schedule/handlers/purge-inbound-webhook-requests.ts), [`inbound-webhook.ts` (partial)](../../../packages/database/src/partials/inbound-webhook.ts), [`inbound-webhook-request.ts`](../../../packages/database/src/schema/inbound-webhook-request.ts).
- Lịch và queue: [`register-schedules.ts`](../../../apps/worker/src/schedule/handlers/register-schedules.ts), [`schedule/worker.ts`](../../../apps/worker/src/schedule/worker.ts), [`queues/trigger/index.ts`](../../../packages/worker-config/src/queues/trigger/index.ts), [`queues/webhook/index.ts`](../../../packages/worker-config/src/queues/webhook/index.ts), [`queues/default/index.ts`](../../../packages/worker-config/src/queues/default/index.ts), [`integration/channel-origin.ts`](../../../apps/worker/src/integration/channel-origin.ts), [`integration/job-context.ts`](../../../apps/worker/src/integration/job-context.ts).
- Dữ liệu: [`partials/trigger.ts`](../../../packages/database/src/partials/trigger.ts), [`schema/trigger.ts`](../../../packages/database/src/schema/trigger.ts), [`schema/trigger-condition.ts`](../../../packages/database/src/schema/trigger-condition.ts), [`schema/webhook.ts`](../../../packages/database/src/schema/webhook.ts), [`schema/webhook-execution.ts`](../../../packages/database/src/schema/webhook-execution.ts), [`schema/inbound-webhook.ts`](../../../packages/database/src/schema/inbound-webhook.ts).
