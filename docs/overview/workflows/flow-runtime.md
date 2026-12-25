# Thực thi flow (Flow Engine)

Flow là cách InboxOS dựng kịch bản hội thoại nhiều bước: gửi tin, chờ, hỏi dữ liệu, rẽ nhánh, gọi API và cập nhật liên hệ. Tài liệu này là bản đồ cách một flow version đi từ bản nháp tới lúc chạy, các điểm vào, vòng lặp node/step, cơ chế tạm dừng và resume, cùng cách hệ thống chống trùng và xử lý lỗi. Quy tắc chi tiết của editor, FlowSpec, giới hạn nút và kênh nằm ở [docs/flows.md](../../flows.md).

## Tóm tắt

- **Mô hình:** `Flow` giữ metadata và con trỏ version (`currentVersionId` cho bản published, `draftVersionId` cho bản nháp); `FlowVersion` chứa graph `nodes`/`edges`/`startNodeId` và cờ `isDraft`, `isLatest`. Bản nháp được sửa tự do; mỗi lần publish tạo một snapshot bất biến; restore đổi bản đang hiệu lực; revert chỉ đồng bộ ngược bản nháp.
- **Thực thi:** flow chạy trên **worker `integration`** bằng job `sendFlow`. Mỗi lần vào node là một job; `beforeStep` và step đầu tiên chạy trong job đó, mỗi step tiếp theo là một job `sendFlow` mới (`startFromStepId`), mỗi node kế tiếp là một job mới (`nodeId`). Step gửi tin đẩy sang **worker `chat`** (`sendFlowMessage`); job integration chờ chat hoàn tất (có giới hạn thời gian) để giữ đúng thứ tự bước.
- **Tạm dừng:** `wait`/`followUp` ghi `ContactOnSmartDelay`; `getUserData` ghi challenge vào conversation; heavy AI step ghi outcome vào Redis và chạy trên **worker `heavy`**. Mỗi cơ chế có đường resume riêng: `resumeWait`, `resumeFollowUp`, `runChallenge`/`resolveStepInput`, `resumeHeavyStep`.
- **An toàn:** BullMQ cung cấp at-least-once; các lớp bảo vệ chính là `flowExecutionKey`, `nodeVisits` (tối đa 3 lần một node trong một lượt), broadcast stop guard, jobId xác định cho state branch/smart delay/heavy step, claim CAS cho challenge/smart delay và lease Redis cho heavy step.
- **Bản đồ liên quan:** [Bản đồ workflow](README.md) và [Kiến trúc hệ thống](../architecture.md).

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Builder (`apps/builder`) | Trình soạn flow, gọi server action publish/restore/revert, hiển thị lỗi validation và trạng thái draft. | `apps/builder/src/features/flows/actions/publish-flow-action.ts`, `apps/builder/src/features/flows/actions/restore-flow-version-action.ts`, `apps/builder/src/features/flows/actions/revert-to-published-action.ts` |
| `packages/flow-config` | Schema node/step, `publishFlowSchema`, channel policy, FlowSpec DSL và compiler, helper encode/decode payload nút bấm. | `packages/flow-config/src/nodes/index.ts`, `packages/flow-config/src/publish-schema.ts`, `packages/flow-config/src/authoring/compile.ts`, `packages/flow-config/src/channel-rules/policies/index.ts`, `packages/flow-config/src/util.ts` |
| `packages/business` | Nghiệp vụ version (`flowVersionService`, `flowService`), cache version, broadcast stop/resume, smart delay, contact activity. | `packages/business/src/flow-version/service.ts`, `packages/business/src/flow/service.ts`, `packages/business/src/broadcast/service.ts`, `packages/business/src/smart-delay/service.ts` |
| Worker `integration` (queue `integration`) | Tiêu thụ `sendFlow`, `runFlowPostback`, `runFlowQuickReply`, `resumeWait`, `resumeFollowUp`, `resumeHeavyStep`, `runChallenge`, `resolveStepInput`, `runRef`; chạy vòng lặp node/step và các handler không gửi tin. | `apps/worker/src/integration/worker.ts`, `apps/worker/src/integration/handlers/flow.ts`, `apps/worker/src/integration/handlers/step.ts` |
| Worker `chat` (queue `chat`) | Tiêu thụ `sendFlowMessage` → `sendFlowStep`: resolve biến, dựng Message, gọi kênh, trả kết quả cho job integration đang chờ. | `apps/worker/src/chat/worker.ts`, `apps/worker/src/chat/handlers/send-flow-step.ts` |
| Worker `heavy` (queue `heavy`) | Chạy các AI step nặng (sinh/sửa/segment ảnh, STT/TTS), ghi kết quả vào custom field rồi kích hoạt resume. | `apps/worker/src/heavy/worker.ts`, `apps/worker/src/integration/handlers/heavy-step-runner.ts` |
| Worker `schedule` | Chạy cron quét `ContactOnSmartDelay` mỗi 5 phút; phát `sendFlow` cho broadcast và các job định kỳ. | `apps/worker/src/schedule/handlers/scan-smart-delay.ts`, `apps/worker/src/schedule/handlers/process-broadcast-contacts.ts` |
| `packages/worker-config` | Khai báo queue, job type, payload `IntegrationJobRunFlowNode`, priority và job option mặc định. | `packages/worker-config/src/queues/integration/index.ts`, `packages/worker-config/src/queues/chat/index.ts`, `packages/worker-config/src/queues/heavy/index.ts`, `packages/worker-config/src/lib/connection.ts` |
| `packages/database` | Schema `Flow`, `FlowVersion`, `ContactOnSmartDelay`, `Message`, `ContactActivity`; challenge lưu trong `Conversation.additionalAttributes`. | `packages/database/src/schema/flow.ts`, `packages/database/src/schema/flow-version.ts`, `packages/database/src/schema/contact-on-smart-delay.ts`, `packages/database/src/partials/conversation.ts` |

Các producer bên ngoài runtime (trigger, automated response, postback/quick reply, broadcast, sequence) được liệt kê ở phần điểm vào bên dưới.

## Luồng chính

### Các điểm vào flow

| Điểm vào | Cách tạo job / đường vào | Ghi chú |
| --- | --- | --- |
| Trigger action | Trigger worker gọi `startAnotherFlow` hoặc `startExternalStep` và enqueue `sendFlow`. | `startExternalStep` kiểm tra flow active, đã publish và node tồn tại qua `flowService.resolveStartTarget`; `startAnotherFlow` yêu cầu flow active + `currentVersionId`. Xem [triggers-and-webhooks.md](triggers-and-webhooks.md) và [docs/trigger-actions.md](../../trigger-actions.md). |
| Automated response | `default-reply`, keyword/router hoặc AI tool `triggerFlow` enqueue `sendFlow`. | Default reply có throttle riêng; global router dùng jobId xác định theo contactInbox + messageId. Xem [ai-replies.md](ai-replies.md). |
| Postback, quick reply, nút bấm | Tin nhắn vào được lưu, sau đó `enqueueFlowAction` enqueue `runFlowPostback` hoặc `runFlowQuickReply`; worker giải mã payload và tìm target. | Nút bấm và quick reply trong flow dùng chung đường này; `flow:clicked` được phát khi không phải webhook trạng thái giao nhận. Xem [inbound-messages.md](inbound-messages.md). |
| Broadcast | Worker `schedule` (`process-broadcast-contacts`) enqueue `sendFlow` với `initialBroadcastDispatch: true`, `metadata.type = "broadcast"` và jobId theo `resumeCount`. | Xem [outbound-campaigns.md](outbound-campaigns.md). |
| Sequence | Producer sequence enqueue `sendSequenceFlow`; worker `integration` gọi `sendFlowDirect` cho từng `contactInbox`. | `sendFlowDirect` gọi thẳng `runFlowNode`, không qua job `sendFlow`. Xem [outbound-campaigns.md](outbound-campaigns.md). |
| Link ref (draft hoặc published) | `runRef` enqueue `sendFlow`; link draft ghim `flowVersionId` của bản nháp, link published chỉ gửi `flowId` (và có thể `nodeId`). | Builder tạo link qua "Get draft link" / "Get published link"; nguồn: `apps/worker/src/integration/handlers/ref.ts`, `apps/builder/src/features/flows/react-flow/flow-edit-toolbar.tsx`. |
| Đường nội bộ khác | Comment automation, rich response, AI agent action, handover response, poll, questionnaire… cũng enqueue `sendFlow`. | Xem [Bản đồ workflow](README.md) để tra tài liệu tương ứng. |

### Version được chọn khi chạy

`detectFlowVersion` (`apps/worker/src/lib/db.ts`) quyết định version theo dữ liệu job:

- **Draft:** chỉ đi qua link draft. Job mang `flowVersionId` của bản nháp; `detectFlowVersion` đọc đúng version đó và các continuation giữ nguyên ghim này.
- **Pinned (ghim):** job có `flowVersionId` (link draft, resume của run đã ghim, `startAnotherNode`, một số continuation khác). Worker đọc version theo `id + workspaceId`, không cần flow đang active, và đặt `useLatestFlowVersion = false`; các job kế tiếp tiếp tục gửi `flowVersionId`.
- **Latest (mặc định):** job chỉ có `flowId`. Worker tìm flow đang active, lấy `currentVersionId` và đặt `useLatestFlowVersion = true`; continuation bỏ `flowVersionId`, nên mỗi `sendFlow` kế tiếp lại đọc bản published hiện hành. Nếu flow bị pause/xoá/chưa publish, bước phân giải này thất bại.

Một điểm riêng của postback/quick reply: nếu payload nút bấm mang `flowVersionId` (nút được gửi từ run ghim), `runFlowAction` dùng version đó để tìm target; sau đó `runStepsAndQuickReplies` đặt `useLatestFlowVersion: true`, nên các bước kế tiếp của lần tap bám bản published hiện hành. Bản thân payload nút bấm chỉ ghim version khi run gửi nó là run ghim (`sendFlowStep` truyền `flowVersionId` theo job).

### Thực thi một node/step

```mermaid
sequenceDiagram
    autonumber
    participant P as Producer
    participant IQ as Integration queue
    participant W as Integration worker
    participant DB as PostgreSQL
    participant RS as Redis
    participant CQ as Chat queue
    participant CX as Chat worker
    participant CH as Channel

    P->>IQ: add sendFlow
    IQ->>W: sendFlow job
    W->>DB: đọc conversation, contactInbox, flow version
    alt Broadcast guard
        W->>DB: findSendableBroadcast
        Note over W: không còn sendable thì skip, chỉ lần dispatch đầu mới reset contact
    end
    W->>W: chọn node bắt đầu hoặc target button/quick reply
    W->>DB: ghi flowExecuted và flowNodeExecuted
    W->>W: chạy beforeStep và step đầu tiên
    opt Step gửi tin
        W->>CQ: add sendFlowMessage
        CQ->>CX: sendFlowMessage job
        CX->>DB: resolve biến, tạo Message
        CX->>CH: gọi API gửi
        CX-->>W: hoàn tất hoặc hết thời gian chờ
    end
    alt Còn step kế tiếp
        W->>IQ: add sendFlow với startFromStepId
    else Hết step, còn node kế tiếp
        W->>IQ: add sendFlow với nodeId kế tiếp
    else Chờ hoặc heavy step
        W->>DB: ghi smart delay hoặc challenge
        W->>RS: ghi heavy step outcome
    else Không còn gì để chạy
        W-->>IQ: job hoàn tất, flow dừng
    end
```

1. **Nhận job.** Producer enqueue `sendFlow` (hoặc `runFlowPostback`/`runFlowQuickReply` cho tap). Payload có thể mang `flowId`, `flowVersionId`, `nodeId`, `startFromStepId`, `targetType`/`targetId`, `metadata`, `nodeVisits`, `commentAnchor`, `flowExecutionKey`… (`IntegrationJobRunFlowNode` trong `packages/worker-config/src/queues/integration/index.ts`). Worker `integration` xử lý job và sinh `flowExecutionKey` nếu job chưa có.
2. **Broadcast guard và phân giải.** `runFlowNode` kiểm tra broadcast trước khi làm gì khác (mục *Nhánh, lỗi và idempotency*), rồi đọc conversation + contactInbox, chọn version như trên, và xác định target:
   - Với `nodeId`: tìm node trong version; nếu không có thì chạy `thenSendFlow` (nếu có) hoặc throw.
   - Không có `nodeId`: tìm node có `data.isStartNode`.
   - Với tap: `resolveFlowActionTarget` tìm button hoặc quick reply theo id trong version; trả về `details` (nút/quick reply), `targetType` và node chứa nó.
3. **Vào node.** `runNodeSteps` tăng `nodeVisits` cho node mới (trừ khi đang chạy lại giữa node bằng `startFromStepId`), dừng nếu vượt `MAX_NODE_EXECUTIONS = 3`, ghi `flowExecuted`/`flowNodeExecuted` vào contact activity, xoá trạng thái quick reply đang chờ của lần vào node trước, rồi chạy `beforeStep` (bỏ qua cho một số target nút/quick reply đã tự nhảy node) và step tại vị trí bắt đầu.
4. **Chạy step.** `executeMultipleSteps` gọi handler trong `flowStepHandlers` (`apps/worker/src/integration/handlers/step.ts`). Handler trả `status` (`success`, `error`, `skip`) hoặc `wait`/`retry`; handler không trả gì được coi là `success`. Step gửi tin gọi `sendFlowMessage` → enqueue job `sendFlowMessage` trên queue `chat` và chờ chat hoàn tất (`enqueueFlowStepMessage` + `waitForChatJobCompletion`). Lỗi enqueue vẫn ném ra để BullMQ retry; còn lỗi hoặc timeout khi chờ chat chỉ được log, không ném lại để tránh gửi trùng.
5. **Điều hướng.** Nếu status là `wait`/`retry`, chuỗi dừng để resume sau. Nếu step có `states` khớp status và có edge tới node đích, worker enqueue `sendFlow` tới node đó. Ngược lại, nếu còn step kế tiếp thì enqueue `sendFlow` với `startFromStepId`; hết step thì theo edge Continue của node; không còn edge thì flow kết thúc.
6. **Gửi tin trên `chat`.** `sendFlowStep` chọn `contactInbox` đích, kiểm tra step có được kênh đích hỗ trợ không, resolve biến (kèm spintax cho nội dung người dùng đọc), dựng và lưu `Message` với `contentAttributes` (flowId, flowVersionId, stepId, nodeId, metadata…), gọi kênh, phát `message:sent`, cập nhật analytics/comment automation, rồi hoàn tất. Khi lỗi, nó phát `message:failed`, ghi `sendError`, phát analytics fallback và **nuốt lỗi** để flow đi tiếp.

**Biến và điều kiện.** Mỗi job `sendFlow` (và lần tap) khởi tạo `initVariables()`; resume từ challenge mang thêm biến `conversation.challengeAttempts`/`challengeResolution`. Bước gửi resolve biến theo thời điểm gửi (dữ liệu liên hệ có thể đổi sau khi flow bắt đầu). `condition` resolve biến rồi đánh giá bằng `contactService.matchesContactFilter`; lỗi đánh giá được log và rẽ vào nhánh `otherwise`. Trường `isWithinWorkingHours` và các điều kiện liên quan lịch làm việc được mô tả ở [docs/working-hours.md](../../working-hours.md).

**Các nhóm step tiêu biểu.** Bước gửi tin (`sendText`, `sendImage`, `sendCard`, `sendWaTemplateMessage`, `sendProducts`, `sendCollection`…) đi qua `chat`. Bước hành động (tag, custom field, gán/đóng hội thoại, tắt/mở bot, `threadControl`…) gọi service nghiệp vụ ngay trong worker `integration`. `pipeline` gọi `handlePipelineStep` (xem [docs/pipelines.md](../../pipelines.md)); `callApi` gọi HTTP đồng bộ trong worker (`externalRequest`) rồi map kết quả; `executeJavascript` gọi `apps/javascript-executor`; `make`, `triggerN8n` gọi webhook ngoài. Các bước AI nặng đi qua worker `heavy`; các bước AI còn lại chạy trong worker `integration` hoặc enqueue job AI riêng theo handler. Bước `splitTraffic` chọn nhánh theo trọng số ngẫu nhiên và enqueue node tương ứng; `startAnotherNode`, `startExternalFlow`, `startExternalNode` enqueue flow/node khác rồi trả về như một step bình thường. Node **Start Flow** (`startFlow`) dùng `beforeStep` là `startExternalFlow` nên cũng khởi chạy flow khác rồi đi tiếp theo edge Continue. `goto` chỉ tồn tại ở FlowSpec DSL và được compiler nối thành edge tới node của step đích.

### Vòng lặp step, node và kết thúc

```mermaid
flowchart TD
    A["sendFlow job vào một node"] --> B["Chạy beforeStep (nếu có)"]
    B --> C["Chạy step tại startFromStepId (mặc định step đầu)"]
    C --> D{"Handler trả wait hoặc retry?"}
    D -->|"có"| E["Dừng chuỗi tại đây, smart delay hoặc challenge sẽ resume"]
    D -->|"không"| F{"Có states khớp status và edge tới node đích?"}
    F -->|"có"| G["Enqueue sendFlow tới node đích"]
    F -->|"không"| H["Không rẽ nhánh"]
    G --> I{"Bước này có chạy tiếp sau nhánh?"}
    I -->|"không"| J["Kết thúc chuỗi của node hiện tại"]
    I -->|"có (Get User Data)"| L{"Còn step kế tiếp trong node?"}
    H --> L
    L -->|"có"| M["Enqueue sendFlow với startFromStepId"]
    M --> A
    L -->|"không"| N{"Có edge Continue từ node?"}
    N -->|"có"| O["Enqueue sendFlow tới node kế tiếp"]
    O --> A
    N -->|"không"| P["Flow kết thúc"]
```

- **Kết thúc flow:** flow không có node "End" riêng. Nó kết thúc khi node hiện tại không còn step kế tiếp và không có edge Continue, hoặc khi gặp `wait`/`retry` (chuỗi dừng, chờ resume).
- **Get User Data vừa rẽ nhánh vừa đi tiếp:** nhánh `success`/`skip` được enqueue trước; phần tiếp theo của node được đính vào nhánh dưới dạng `thenSendFlow` và chỉ chạy sau khi chuỗi của nhánh dừng. Nhánh state thông thường cũng mang `thenSendFlow` để chạy phần tiếp theo sau chuỗi nhánh; riêng các bước tự enqueue node khác (`condition`, `splitTraffic`, `startAnotherNode`, `startExternalFlow`, `startExternalNode`) không mang trường này.
- **Không gửi trùng node khi nhánh và Continue cùng đích:** `branchedNodeId` được truyền qua các job của node để edge Continue không gửi lại node mà nhánh vừa gửi.
- **Chuỗi nút/quick reply nhiều bước:** job tiếp theo giữ `targetType`/`targetId` và dùng `startFromStepId` để chạy tiếp các bước gắn với nút đó, thay vì quay về node chứa nút.

### Tạm dừng và resume

```mermaid
flowchart TD
    S["Bước cần chờ"] --> M{"Loại bước"}
    M -->|"wait"| W["handleWait: ghi ContactOnSmartDelay waitNode, trả status wait"]
    M -->|"followUp"| F["handleFollowUp: ghi ContactOnSmartDelay followUp, trả status wait"]
    M -->|"getUserData"| G["Gửi prompt, ghi challenge vào conversation, trả status wait"]
    M -->|"heavy AI step"| H["Ghi outcome Redis, enqueue heavy job và resumeHeavyStep fallback, trả status wait"]
    W --> W1["Đến hạn: resumeWait (job delayed hoặc cron quét mỗi 5 phút)"]
    F --> F1["Đến hạn: resumeFollowUp, hủy nếu contact đã trả lời"]
    G --> G1["Tin nhắn tới: runChallenge, Skip hoặc timeout: resolveStepInput"]
    H --> H1["Worker heavy ghi kết quả, enqueue resumeHeavyStep"]
    H --> H2["Fallback resumeHeavyStep chạy khi hết deadline"]
    W1 --> C1["Claim CAS hoặc lease: chỉ một job thắng"]
    F1 --> C1
    H1 --> C1
    H2 --> C1
    G1 --> C2["Claim challenge: chỉ một câu trả lời, Skip hoặc timeout thắng"]
    C1 --> R["runFlowNode hoặc runStepsAndQuickReplies tại node/step đích"]
    C2 --> R
    R --> N["Flow chạy tiếp: node kế tiếp hoặc startFromStepId"]
```

| Cơ chế | Lưu trạng thái | Đường resume | Điểm vào lại |
| --- | --- | --- | --- |
| `wait` | `ContactOnSmartDelay` type `waitNode`, `status` pending/scheduled, `triggerAt`, `flowId`, `flowVersionId`, `nodeId` (node kế tiếp), `metadata` | `resumeWait` khi đến hạn; `runWaitResume` claim `scheduled → completed` rồi gọi `runFlowNode` | Node kế tiếp sau wait |
| `followUp` | `ContactOnSmartDelay` type `followUp`; upsert theo hội thoại/bước | `resumeFollowUp`; nếu contact đã gửi tin kể từ `createdAt` thì claim `canceled`, ngược lại claim `completed` và enqueue `sendFlow` | Node kế tiếp sau follow-up |
| `getUserData` | `Conversation.additionalAttributes.challenge` type `step` (`challengeId`, `attempts`, `startedAt`, `nodeId`, `stepId`); nếu `autoSkip` thì thêm smart delay type `stepInputTimeout` | Tin nhắn tới → routing `challenge` → `runChallenge` → `runStepChallenge`; Skip → `resolveStepInput`; timeout → `resumeStepInputTimeout` | Chính step đang hỏi (`startFromStepId`), kèm biến challenge; sau khi có kết quả mới đi tiếp |
| Heavy AI step | Key Redis `heavy-step-outcome:<action>:<hash>` (pending/writing/succeeded/failed + lease); job kết quả trên queue `heavy` | Worker `heavy` enqueue `resumeHeavyStep` ngay; một job fallback `resumeHeavyStep` được hẹn sau deadline; `claimHeavyStepResume` chỉ cho một job chạy | Chính heavy step (`startFromStepId`); step đọc outcome và trả `success`/`skip`/`error` để flow rẽ tiếp |
| Quick reply retry/follow-up | `Conversation.additionalAttributes.challenge` type `quickReply`; `ContactOnSmartDelay` type `quickReplyFollowUp` | `runQuickReplyChallenge` / `resumeQuickReplyFollowUp` | Target quick reply hoặc node kế tiếp của quick reply |

Một số chi tiết quan trọng:

- **Wait:** `handleWait` tính `triggerAt` từ `duration`/`date`/`random` (và có thể cần giá trị custom field), tìm node nối sau wait; không có node nối thì `skip`. Nếu `triggerAt` cách hiện tại không quá 5 phút (`ENQUEUE_DELAY_MS`), job resume được enqueue ngay với `delay`; nếu xa hơn, dòng ở trạng thái `pending` và cron `scanSmartDelay` (mỗi 5 phút) sẽ claim các dòng đến hạn (chuyển `pending` → `scheduled`) rồi enqueue job resume tương ứng. Khi job resume chạy sớm hơn `triggerAt`, nó bỏ qua; cron cũng có bước sweep dòng `scheduled` bị kẹt quá 10 phút.
- **Follow-up:** chỉ chạy nếu contact chưa trả lời và bot còn active; `buildSendFlowResumeJob` dựng lại `sendFlow` từ dòng smart delay. `commentAnchor` không đi qua smart delay (giới hạn đã biết).
- **Get User Data:** lần đầu ghi challenge trước khi gửi prompt; lần sau (đã có câu trả lời/Skip/timeout) handler nhận biết qua `ctx.variables.conversation.challengeAttempts` hoặc lý do resolution. Câu trả lời hợp lệ được claim challenge, ghi custom field nếu cấu hình và trả `success`; câu trả lời không hợp lệ tăng `attempts`, gửi `retryMessage` rồi hỏi lại và trả `wait`/`retry`; khi `autoSkip` bật và hết lượt hoặc quá hạn thì trả `skip`. Timeout/Skip/concurrent reply được claim atomic nên chỉ một kết quả thắng.
- **Heavy step:** `runViaHeavyWorker` tạo outcome state Redis, enqueue job trên `heavy` và một job `resumeHeavyStep` fallback; trả `wait`. Worker `heavy` chạy provider, ghi custom field theo cơ chế claim `writing` (tránh ghi hai lần), chuyển outcome sang `succeeded`/`failed` rồi enqueue resume. Job nào claim được lease trước sẽ gọi `runFlowNode`; job kia thấy đã `resumed`/đang `resuming` thì bỏ qua. Nếu job nặng hết attempts, worker `heavy` đánh dấu outcome `failed` và vẫn kích hoạt resume để flow rẽ nhánh lỗi thay vì treo.

### Vòng đời version và publish

```mermaid
stateDiagram-v2
    state "Bản nháp duy nhất (isDraft = true)" as Draft
    state "Bản published hiện hành (isLatest = true, currentVersionId)" as Current
    state "Bản published cũ (isLatest = false)" as Superseded

    [*] --> Draft: tạo flow
    Draft --> Draft: sửa hoặc autosave
    Draft --> Current: publish tạo snapshot bất biến
    Current --> Superseded: publish bản mới hoặc restore bản khác
    Superseded --> Current: restore đổi isLatest và currentVersionId
    note right of Draft
      Mỗi flow có đúng một bản nháp.
      publish đồng bộ draft theo bản vừa publish.
      restore chép nội dung bản được chọn vào draft.
      revertDraftToPublished chép bản published hiện hành vào draft mà không đổi con trỏ.
    end note
```

- **Tạo và sửa:** mỗi flow có đúng một dòng `FlowVersion.isDraft = true`. Autosave/`updateDraft` chỉ ghi đè `nodes`/`edges` của bản nháp; bản nháp không bị validate theo capability của kênh. `flows.create` có thể tạo kèm bản published nếu gửi `publish: true`; khi đó flow, draft và bản published được ghi trong cùng transaction.
- **Publish:** `flowVersionService.publish` chuẩn hoá graph, kiểm tra `publishFlowSchema` (gồm channel validation), kiểm tra tham chiếu pipeline và decision profile, rồi trong một transaction: bỏ `isLatest` của các bản cũ, đồng bộ draft theo graph vừa publish, chèn bản published mới (`isDraft = false`, `isLatest = true`) và cập nhật `Flow.currentVersionId`. Hành động builder và Public API dùng chung service này. Sau transaction, `afterPublish` xoá cache version, enqueue đồng bộ welcome message flow của Messenger và dọn trạng thái quick reply gắn với version cũ (best-effort).
- **Restore:** `flowVersionService.restore` validate graph của bản được chọn bằng `assertFlowGraphPublishable` (bản dùng block không còn được kênh hỗ trợ sẽ bị từ chối), rồi đổi `isLatest`, cập nhật `currentVersionId`, chép nội dung bản đó vào draft, xoá cache version và enqueue đồng bộ welcome message.
- **Revert draft:** `revertDraftToPublished` chỉ chép `nodes`/`edges`/`startNodeId` của bản published hiện hành vào draft; không đổi `currentVersionId`, không đổi `isLatest`, không xoá cache, và builder hỏi xác nhận trước vì thao tác này bỏ công sửa nháp.
- **Cache:** `flowVersionService.list` và `getMessengerAdsStartNode` dùng cache tag `flows:<flowId>:versions`. Publish/restore và các thao tác tạo/nhân bản flow xoá tag này; revert không cần vì danh sách published không đổi. Runtime `detectFlowVersion` đọc trực tiếp PostgreSQL, không đọc cache version; vì vậy publish có hiệu lực với các job unpinned kế tiếp ngay sau khi transaction commit. Một job đang chạy vẫn dùng version đã resolve ở đầu job.
- **Validate theo kênh:** `publishFlowSchema` gắn `refineStepsByChannel`; mỗi policy kênh trong `CHANNEL_FLOW_POLICIES` khai báo step được hỗ trợ, giới hạn nút (step/card), độ dài text, quy tắc media/carousel/product… Publish, restore và import đều từ chối graph có block không gửi được trên kênh đã chọn. Runtime còn kiểm tra lại trên kênh thực tế của `contactInbox` (flow omnichannel hoặc node bị nhảy tới từ flow khác có thể đến kênh hẹp hơn): `sendFlowStep` bỏ step không hỗ trợ và cắt bớt nút card vượt giới hạn kênh. Chi tiết bảng giới hạn và quy tắc xem [docs/flows.md](../../flows.md).
- **FlowSpec DSL:** người dùng API (thường là agent) có thể gửi `{ formatVersion, name, channel?, steps }` thay vì `{ nodes, edges }`; `compileFlowSpec` biên dịch sang graph, kiểm tra `goto` chỉ trỏ tới step khai báo trước đó, resolve tên template/custom field/pipeline theo workspace. `flows.validate` compile và validate mà không ghi DB; `flows.create`, `flows.updateDraft`, `flows.publish` nhận một trong hai dạng spec hoặc graph; `GET /v1/schemas/flow-spec` trả tài liệu step type sinh từ schema. Không chép lại DSL ở đây; xem [docs/flows.md](../../flows.md#flow-spec-dsl-agent-authoring).

## Nhánh, lỗi và idempotency

```mermaid
flowchart TD
    A["Step trả status success, error hoặc skip"] --> B{"wait hoặc retry?"}
    B -->|"có"| C["Dừng chuỗi, chờ resume"]
    B -->|"không"| D{"Có states khớp status và edge tới node đích?"}
    D -->|"có"| E["Enqueue sendFlow tới node đích"]
    D -->|"không"| F["Không rẽ nhánh, đi tiếp bước/node"]
    E --> G{"Get User Data?"}
    G -->|"có"| H["Phần tiếp theo chờ nhánh qua thenSendFlow"]
    G -->|"không"| I["Kết thúc chuỗi của node hiện tại"]
    J["Gửi tin thất bại trong chat worker"] --> K["message:failed + sendError + analytics fallback"]
    K --> L["Nuốt lỗi, bước/node vẫn chạy tiếp"]
    M["Handler ném lỗi hoặc sendFlow thiếu target/version"] --> N["BullMQ retry (2 lần, backoff 5 giây)"]
    N --> O["Hết attempts: log Job has failed, giữ job trong failed set"]
```

**Rẽ nhánh và trạng thái lỗi.**

- Step có thể khai báo `states` kiểu `success`/`error`/`skip`; mỗi state có id là `sourceHandle` của edge tới node đích. Worker tìm edge bằng `seekConnectedNode(flowVersion, state.id)`. Nếu không có state khớp hoặc không có edge, step không rẽ nhánh và luồng đi tiếp bước/node bình thường (với `error` cũng vậy nếu không có nhánh error).
- Bước `getUserData` là ngoại lệ có cả nhánh và phần tiếp theo: nhánh được xử lý trước, phần tiếp theo chạy sau thông qua `thenSendFlow`. Các bước tự enqueue node khác (`condition`, `splitTraffic`, `startAnotherNode`, `startExternalFlow`, `startExternalNode`) không mang `thenSendFlow`, nên phần tiếp theo của chuỗi chạy song song với node vừa được enqueue (nếu có).
- Với nút/quick reply, từng bước con trong chuỗi của nút vẫn có thể rẽ nhánh theo `states`; chỉ khi chuỗi bước con kết thúc thì worker mới xét edge của nút.

**Lỗi và retry.**

- **Gửi tin thất bại:** `sendFlowStep` bắt lỗi, phát `message:failed` (với `willRetry: false`), ghi `sendError`, phát analytics fallback và **không ném lại**. Job `chat` hoàn tất, job integration đang chờ tiếp tục và flow vẫn đi bước tiếp theo. Job `chat` không retry lỗi gửi trong đường này. `message:failed` được các listener analytics/flow/broadcast/sequence và error-log tiêu thụ; error-log bỏ qua lỗi gửi thuộc broadcast/sequence để tránh một dòng lỗi cho mỗi người nhận.
- **Handler ném lỗi hoặc không tìm thấy target/version:** lỗi lan ra ngoài `runFlowNode` (trừ khi handler tự bắt và trả status). BullMQ retry theo mặc định `attempts: 2`, backoff exponential 5 giây; hết attempts, job thất bại được giữ trong failed set (mặc định 5000 job) và ghi log `Job has failed`. Với `runFlowPostback`/`runFlowQuickReply`, lỗi phân giải version hoặc target do flow đã pause/xoá/chưa publish được ghi log và **bỏ qua** thay vì throw, vì cú tap đã xảy ra và retry không giúp gì.
- **Target biến mất giữa chừng:** nếu job `sendFlow` mang `thenSendFlow` mà node/target không còn trong version (flow vừa publish xoá node), worker enqueue continuation đó thay vì làm mất phần còn lại; không có continuation thì throw.
- **Broadcast:** xem mục idempotency bên dưới; lỗi trong lúc chạy flow broadcast đánh dấu `failedAt` cho người nhận trong `contactsOnBroadcasts`.
- **Smart delay và heavy:** job resume thất bại sẽ gọi `requeueClaimedRunOrLog` để trả dòng smart delay về trạng thái có thể claim lại trước khi BullMQ retry; heavy step có fallback theo deadline và lease Redis để tránh treo flow.

**Chống trùng và idempotency.**

- **`flowExecutionKey`:** là danh tính của một lần chạy xuyên các job. Worker tạo từ `job.id` + `job.timestamp` nếu job chưa mang key (key ổn định qua các lần retry của cùng job, đổi khi job id được tái sử dụng), hoặc nhận key từ payload; continuation truyền lại key của cha. Key có tiền tố ngẫu nhiên (`flow-inline-`, `integration-job-`) bị coi là không bền vững và không dùng cho jobId xác định. Một số đường vào lại (ví dụ `runStepChallenge` sau câu trả lời Get User Data) không truyền key, nên heavy step dùng key ngẫu nhiên và state branch không có jobId xác định để chống trùng.
- **State branch:** nếu có `flowExecutionKey` bền vững, jobId của nhánh được tính bằng SHA-256 của `(flowExecutionKey, nodeVisits, sourceStepId, stateId, targetNodeId)`. Retry của job cha vì thế không enqueue lại cùng một nhánh; vòng lặp cố ý sẽ có `nodeVisits` khác nên vẫn chạy được.
- **`nodeVisits`:** đếm số lần vào một node trong một lượt không bị gián đoạn; chỉ tăng khi vào node mới (không tăng khi chạy lại giữa node bằng `startFromStepId`), tối đa 3. Vượt ngưỡng thì log cảnh báo kèm map `nodeVisits` và dừng, tránh vòng lặp vô hạn do flow cấu hình sai. Bộ đếm không nằm trong payload của resume wait/follow-up/challenge/quick reply nên bắt đầu lại sau khi chờ; heavy step mang `nodeVisits` theo continuation.
- **Broadcast stop/resume guard:** mỗi job `sendFlow` có `metadata.type = "broadcast"` đều kiểm tra `broadcastService.findSendableBroadcast` (broadcast phải đang `sending` và chưa bị xoá). Nếu không còn sendable, worker bỏ qua flow; **chỉ** job có `initialBroadcastDispatch: true` (do `process-broadcast-contacts` đặt cho lần dispatch đầu) mới được reset người nhận (`resetContactForResume`, chỉ khi chưa có `failedAt`) để một lần Resume sau có thể gửi lại. Mọi continuation phải để trống cờ này; nếu lỡ đặt lại, một lần Resume sẽ phát lại đầu flow và gây gửi trùng. Ngược lại, thiếu cờ chỉ dẫn tới bỏ qua không reset (có thể gửi thiếu nhưng không gửi trùng).
- **JobId xác định:** smart delay dùng `smart-delay-<rowId>-<triggerAt>`; heavy step dùng `heavy-<action>-<hash>` (hash từ action, contactInbox, conversation, `parentJobId = flowExecutionKey`, stepId); worker heavy enqueue resume ngay với `heavy-resume-<jobId|flowExecutionKey>`, còn fallback dùng `heavy-resume-fallback-<hash>`; broadcast dispatch dùng `broadcast-send-contact-<broadcastId>-<contactId>-{flow|template}-r<resumeCount>`. `runWaitResume` dùng id của job resume làm `flowExecutionKey` cho `runFlowNode`.
- **Claim nguyên tử:** smart delay `claimForRun` chỉ chuyển một dòng `scheduled` sang `completed`/`canceled`; challenge `settleChallenge`/`claimPendingChallenge` chỉ cho một câu trả lời/Skip/timeout thắng; heavy step dùng lease Redis (`resumeLeaseToken`, `resumeLeaseUntil`) để job thường và job fallback không cùng chạy. Duplicate tap Skip được hội tụ bởi `deduplication` của job `resolveStepInput`, nhưng claim challenge mới là chốt chặn cuối.
- **Comment anchor:** với flow bắt nguồn từ comment, một `commentAnchor` private chỉ được dùng cho message-producing step đầu tiên chạy xong mà không `error`, rồi chuyển thành `spent` để các bước sau gửi theo đường thường; anchor `public` không bị tiêu hao. Anchor được truyền qua các continuation nhưng không qua smart delay (wait/follow-up).
- **Ghi nhận hoạt động:** `flowExecuted`/`flowNodeExecuted` được ghi trước khi chạy handler, với khóa idempotent theo activity; retry hoặc vào node lần hai không tạo bản ghi trùng.

## Dữ liệu và trạng thái

| Dữ liệu | Nơi lưu | Vai trò |
| --- | --- | --- |
| `Flow` | PostgreSQL (`packages/database/src/schema/flow.ts`) | Metadata flow, `active`, `enableInInbox`, `currentVersionId`, `draftVersionId`, `folderId`. |
| `FlowVersion` | PostgreSQL (`packages/database/src/schema/flow-version.ts`) | Snapshot bất biến hoặc bản nháp: `nodes` (JSONB), `edges` (JSONB), `startNodeId`, `isDraft`, `isLatest`. |
| `Conversation.additionalAttributes.challenge` | PostgreSQL (`packages/database/src/partials/conversation.ts`) | Challenge đang chờ cho `getUserData` (`type: "step"`) hoặc retry quick reply (`type: "quickReply"`): flow/version/node/step, `attempts`, `challengeId`… |
| `ContactOnSmartDelay` | PostgreSQL (`packages/database/src/schema/contact-on-smart-delay.ts`) | Lịch resume cho `waitNode`, `followUp`, `quickReplyFollowUp`, `stepInputTimeout`; `status` pending/scheduled/completed/failed/canceled, `triggerAt`, `metadata`, `flowVersionId`, `nodeId`, `stepId`. |
| `Message` + `contentAttributes` | PostgreSQL / TimescaleDB | Message gửi ra kèm `flowId`, `flowVersionId`, `stepId`, `nodeId`, `metadata`, `richResponse`; phục vụ analytics và button payload. |
| `ContactActivity` | PostgreSQL (`packages/database/src/schema/contact-activity.ts`) | Dấu vết `flowExecuted`, `flowNodeExecuted` theo contact; nguồn cho bộ lọc/automation dựa trên hoạt động. |
| `ContactsOnBroadcasts` | PostgreSQL | `sent`, `failedAt` cho từng người nhận; dùng bởi broadcast guard và reset khi Resume. |
| Job payload `sendFlow` | Redis (BullMQ `integration`) | Trạng thái tiến trình ngắn hạn: node/step hiện tại, `flowVersionId` (ghim hay không), `flowExecutionKey`, `nodeVisits`, `metadata`, `startedByContactMessage`, `commentAnchor`, `thenSendFlow`, `branchedNodeId`, `trackingContext`, `appointmentId`, `sendFrom`, `sentByUserId`, `triggerMessageId/CreatedAt`. |
| Heavy step outcome | Redis hot (`heavy-step-outcome:<action>:<hash>`) | Trạng thái `pending`/`writing`/`succeeded`/`failed`, `resultStatus`, `outputValues`, `errorMessage`, `deadlineAt`, `resumeStatus`/lease. |
| Cache version | Redis (`flows:<flowId>:versions`) | Cache danh sách version cho builder và start node cho Messenger Ads; không phải nguồn dữ liệu của runtime. |
| Job state BullMQ | Redis | waiting/active/delayed/prioritized/completed/failed; `removeOnComplete`/`removeOnFail` theo cấu hình queue. |

- Không có bảng "flow run" được luồng hiện tại ghi/đọc: `packages/database/src/schema/flow-run.ts` tồn tại trong schema nhưng handler flow không dùng. Tiến trình một lần chạy được mã hoá bởi các job `sendFlow` liên tiếp, dòng `ContactOnSmartDelay` và challenge trên conversation; vì vậy flow là chuỗi công việc phân tán, không phải một state machine lưu trong DB.
- Version đang chạy được xác định lại ở mỗi job unpinned; chỉ run ghim mới giữ nguyên `flowVersionId`. Vì vậy publish giữa chừng ảnh hưởng tới các job unpinned kế tiếp, còn draft chỉ ảnh hưởng qua link draft.
- Smart delay được ghi vào `ContactOnSmartDelay` trước khi enqueue job resume; challenge được ghi trước khi gửi prompt. Nhờ vậy một lỗi enqueue hoặc lỗi gửi prompt vẫn có đường phục hồi qua cron/claim thay vì mất trạng thái chờ.

## Ghi chú vận hành

- **Priority trên queue:** trên `integration`, job live (tin nhắn, postback/quick reply, trigger, automated response và mọi continuation của run không phải broadcast/sequence) **không có priority**; broadcast và sequence có priority `5`; job trong ngữ cảnh replay comment bị lỡ có priority `10` (khi producer gắn qua `withReplayPriority`). `flowContinuationJobOptions(metadata)` quyết định tier cho các job `sendFlow`/resume theo metadata; broadcast dispatch đặt priority `5` ngay từ lần enqueue đầu, và producer replay có thể phủ priority `10`. Trên `chat`, `enqueueFlowStepMessage` chỉ gắn `BROADCAST_SEND_PRIORITY` cho step có metadata broadcast; step của sequence không được gắn priority ở helper này. BullMQ chạy mọi job không priority trước job có priority, nên continuation của flow live vẫn FIFO cùng tin nhắn khách.
- **Chi phí một bước:** mỗi lần vào node/step là một job `integration`; step gửi tin giữ slot integration trong lúc chờ job `chat` (tối đa `CHAT_JOB_WAIT_TIMEOUT_MS`, mặc định 120 giây theo [docs/scaling-messaging.md](../../scaling-messaging.md)). Throughput xấp xỉ `INTEGRATION_WORKER_CONCURRENCY ÷ thời gian một lần gửi`. Khi tải cao, tăng integration/chat concurrency, tăng pool DB và tách worker theo nhóm; xem [docs/scaling-messaging.md](../../scaling-messaging.md).
- **Chế độ worker:** `worker standalone` gộp core + schedule + sequence; `worker <name>` cô lập một nhóm (ví dụ `worker heavy`); integration giữ lock job 10 phút, heavy giữ lock ít nhất 5 phút để job bỏ dở được giao lại sau khi lock hết hạn.
- **Quan sát:** worker `integration` log độ sâu `integration`/`chat`/`low` mỗi 60 giây; job thất bại log `Job has failed`; smart delay sweep/cron log khi bị kẹt hoặc backlog; heavy worker có metric theo action/provider (`heavy` metrics); `flow:clicked`, `message:sent`, `message:failed` và `analytics:dashboard` là nguồn analytics flow; `logDiagnostic` ghi payload thô khi cần điều tra nút bấm. `message:failed` không ghi `ErrorLog` cho broadcast/sequence để tránh nổ số dòng lỗi theo người nhận; analytics broadcast/sequence vẫn nhận.
- **Giới hạn đã biết theo mã nguồn hiện tại:**
  - `commentAnchor` không đi qua smart delay: flow từ comment có `wait`/`followUp` trước bước gửi đầu tiên sẽ mất anchor sau khi resume (private reply quay về gửi DM theo cửa sổ 24 giờ; public reply thành DM thường).
  - Các bước tự enqueue flow/node khác không mang `thenSendFlow`; phần tiếp theo của chuỗi hiện tại có thể chạy song song với node vừa được enqueue.
  - Broadcast dừng khi người nhận đang ở bước `wait`: resume wait cố ý không mang `initialBroadcastDispatch`; người nhận bị bỏ qua không reset nên lần Resume sau không gửi lại người đó, tránh gửi trùng.
  - Flow unpinned bị pause/xoá/chưa publish giữa chừng: job unpinned kế tiếp không phân giải được version. Với tap không ghim version, handler bỏ qua; với wait resume hoặc continuation, job thất bại và retry. Node id bị xoá sau publish cũng làm resume không tìm thấy target.
  - Re-entry qua webview (booking, form, mini app) tạo `metadata` mới nên không mang `metadata` broadcast; flow còn lại sau webview không đi qua broadcast guard (không tạo gửi trùng vì không có marker reset).
- **Vận hành an toàn:** không sửa `metadata`/`flowVersionId`/`initialBroadcastDispatch` tuỳ tiện khi thêm producer mới; job `sendFlow` mới cần forward đủ các trường của `IntegrationJobRunFlowNode` (xem `buildSendFlowJob`/`pickSendFlowExtras`) để tránh mất anchor hoặc attribution. Khi thêm loại mass-send mới, thêm vào bảng priority trong `flowContinuationJobOptions` và kiểm tra lại broadcast guard.

## Nguồn và tài liệu liên quan

**Tài liệu chuyên sâu**

- [docs/flows.md](../../flows.md) — mô hình version, draft/published, publish/restore/revert, cache, channel validation, giới hạn nút, FlowSpec DSL và API publish/validate.
- [docs/scaling-messaging.md](../../scaling-messaging.md) — topology queue/worker, priority ladder, one-job-per-step và sizing.
- [docs/trigger-actions.md](../../trigger-actions.md) — hành động trigger, sequence action và loop protection.
- [docs/working-hours.md](../../working-hours.md) — điều kiện `isWithinWorkingHours`, tự động gán theo ca.
- [docs/pipelines.md](../../pipelines.md) — bước Pipelines trong flow (mục "Flow step").
- [docs/broadcasts.md](../../broadcasts.md) — vòng đời broadcast và audience.
- [Bản đồ workflow](README.md) và các trang cùng bộ: [inbound-messages.md](inbound-messages.md), [ai-replies.md](ai-replies.md), [outbound-campaigns.md](outbound-campaigns.md), [triggers-and-webhooks.md](triggers-and-webhooks.md), [comment-automation.md](comment-automation.md), [commerce-and-store.md](commerce-and-store.md), [realtime.md](realtime.md).
- [Kiến trúc hệ thống](../architecture.md) — hàng đợi, worker, dữ liệu và triển khai.

**Mã nguồn chính**

- Vòng lặp thực thi: [`apps/worker/src/integration/handlers/flow.ts`](../../../apps/worker/src/integration/handlers/flow.ts), [`flow-utils.ts`](../../../apps/worker/src/integration/handlers/flow-utils.ts), [`flow-continuation.ts`](../../../apps/worker/src/integration/handlers/flow-continuation.ts), [`step.ts`](../../../apps/worker/src/integration/handlers/step.ts).
- Gửi tin trong flow: [`apps/worker/src/chat/handlers/send-flow-step.ts`](../../../apps/worker/src/chat/handlers/send-flow-step.ts), [`apps/worker/src/chat/worker.ts`](../../../apps/worker/src/chat/worker.ts).
- Wait/follow-up/challenge/heavy: [`wait-resume.ts`](../../../apps/worker/src/integration/handlers/wait-resume.ts), [`follow-up.ts`](../../../apps/worker/src/integration/handlers/follow-up.ts), [`challenge.ts`](../../../apps/worker/src/integration/handlers/challenge.ts), [`get-user-data/handler.ts`](../../../apps/worker/src/integration/handlers/get-user-data/handler.ts), [`step-input-resolution.ts`](../../../apps/worker/src/integration/handlers/step-input-resolution.ts), [`heavy-step-runner.ts`](../../../apps/worker/src/integration/handlers/heavy-step-runner.ts), [`heavy-step-resume.ts`](../../../apps/worker/src/integration/handlers/heavy-step-resume.ts), [`apps/worker/src/heavy/worker.ts`](../../../apps/worker/src/heavy/worker.ts).
- Version, publish, validation: [`packages/business/src/flow-version/service.ts`](../../../packages/business/src/flow-version/service.ts), [`assert-publishable.ts`](../../../packages/business/src/flow-version/assert-publishable.ts), [`packages/business/src/flow/service.ts`](../../../packages/business/src/flow/service.ts), [`packages/flow-config/src/publish-schema.ts`](../../../packages/flow-config/src/publish-schema.ts), [`channel-step-refinement.ts`](../../../packages/flow-config/src/channel-rules/channel-step-refinement.ts), [`authoring/compile.ts`](../../../packages/flow-config/src/authoring/compile.ts).
- Queue, payload và priority: [`packages/worker-config/src/queues/integration/index.ts`](../../../packages/worker-config/src/queues/integration/index.ts), [`queues/chat/index.ts`](../../../packages/worker-config/src/queues/chat/index.ts), [`queues/heavy/index.ts`](../../../packages/worker-config/src/queues/heavy/index.ts).
- Smart delay và broadcast dispatch: [`smart-delay.ts`](../../../apps/worker/src/integration/handlers/smart-delay.ts), [`scan-smart-delay.ts`](../../../apps/worker/src/schedule/handlers/scan-smart-delay.ts), [`process-broadcast-contacts.ts`](../../../apps/worker/src/schedule/handlers/process-broadcast-contacts.ts), [`packages/business/src/broadcast/service.ts`](../../../packages/business/src/broadcast/service.ts).
- Điểm vào: [`default-reply.ts`](../../../apps/worker/src/integration/handlers/automated-response/default-reply.ts), [`global-router.ts`](../../../apps/worker/src/integration/handlers/automated-response/global-router.ts), [`replies.ts`](../../../apps/worker/src/integration/handlers/automated-response/replies.ts), [`packages/automated-response/src/enqueue-flow-action.ts`](../../../packages/automated-response/src/enqueue-flow-action.ts), [`flow-actions.ts`](../../../apps/worker/src/trigger/services/actions/flow-actions.ts), [`sequence-flow.ts`](../../../apps/worker/src/integration/handlers/sequence-flow.ts), [`send-flow-direct.ts`](../../../apps/worker/src/integration/handlers/send-flow-direct.ts), [`ref.ts`](../../../apps/worker/src/integration/handlers/ref.ts).
