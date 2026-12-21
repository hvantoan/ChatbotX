# AI trả lời và bàn giao (AI replies & handover)

Trang này mô tả cách InboxOS biến một tin nhắn vào thành câu trả lời tự động của AI hoặc chuyển hội thoại cho người: thứ tự ưu tiên giữa Keywords, Search Products, Global Router, AI agent mặc định và Default Reply; các chốt AI pause; sales guard; handover; và vòng quét auto-reply cho hội thoại chưa được trả lời. Đây là bản đồ tổng quan — quy tắc chi tiết nằm ở các tài liệu chuyên sâu được dẫn ở cuối trang.

## Tóm tắt

- Tin nhắn vào được Integration worker lưu rồi định tuyến (xem [inbound-messages.md](inbound-messages.md)). Với hội thoại đang bật bot, `enqueueMessage` đẩy job `processAutomatedResponse` lên queue `aiAgent`; với hội thoại đang tắt bot, tin có text đi vào `processHandoffReentry` để xét quay lại bot.
- Worker xử lý theo một thứ tự cố định: giờ hoạt động của workspace → công tắc bot → Keywords inbound → Search Products → AI pause → Global Router → AI agent mặc định → Default Reply/fallback/handover. Nhánh đầu tiên trả lời được sẽ kết thúc lượt; các nhánh sau không chạy.
- **Smart response delay** gom các tin đến gần nhau vào một cửa sổ chờ, và chỉ áp dụng khi tin không khớp Keyword đồng thời workspace có AI agent mặc định hoặc Global Router.
- Câu trả lời AI dùng AI agent mặc định, danh sách model kế thừa workspace default, lọc provider health, prompt + tools + knowledge; gửi qua queue `chat` và ghi analytics ở bước gửi.
- **AI pause** là resolver 5 tầng: kill switch > schedule > conversation > channel default > workspace default. Khi pause, không model nào được gọi; hệ thống có thể soạn `AIDraft` và vẫn chạy Default Reply.
- **Handover** dùng `handoffExecutorService` (tắt bot atomic, idempotent) cho tool, sales guard, Global Router và fallback; nhân viên trả lời tự động pause AI; quay lại bot qua action rule `transfer_to_bot` hoặc bật bot thủ công. Messenger còn có luồng bàn giao với AI của kênh và take-back.
- **Auto-reply sweep** chạy mỗi 5 phút, re-queue đúng job cũ cho tin chưa được trả lời; nó không tạo đường gửi mới và mọi chốt của luồng live vẫn được kiểm tra lại khi job chạy.

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Integration worker | Nhận tin, quyết định tuyến, chạy `processAutomatedResponse`, handover, hand-back và take-back của kênh | `apps/worker/src/integration/handlers/incoming-message.ts`, `apps/worker/src/integration/routing.ts`, `apps/worker/src/integration/handlers/automated-response/index.ts`, `apps/worker/src/integration/handlers/handover-response.ts`, `apps/worker/src/integration/handlers/ai-handover-take-back.ts` |
| `@inboxos.io/automated-response` | Enqueue, smart delay, khóa/timer, đọc tin chờ, khớp Keyword, gửi flow/text của rule, enqueue handoff re-entry | `packages/automated-response/src/enqueue-message.ts`, `enqueue-job.ts`, `process-messages.ts`, `dispatch-reply.ts`, `keyword-match.ts`, `smart-delay.ts`, `enqueue-handoff-reentry.ts` |
| `@inboxos.io/business` | Service layer: AI agent, model defaults, provider health, AI pause, decision/Global Router, AI handover settings, auto-reply, hội thoại và working hours | `packages/business/src/ai-agent/`, `ai-defaults/`, `ai-provider-health/`, `ai-pause/`, `decision/`, `ai-handover-settings/`, `auto-reply-unreplied/`, `conversation/`, `working-hours/` |
| `@inboxos.io/ai` | Context hội thoại (history + summary), prompt guard, toolset, timeouts/backoff của chuỗi provider | `packages/ai/src/server/`, `packages/ai/src/constants/index.ts` |
| `@inboxos.io/decision-config` | Schema profile AI Router/Global Router: câu hỏi, route, fallback, metadata mapping | `packages/decision-config/src/profile.ts` |
| AI agent worker | Consumer của queue `aiAgent`: automated response, handoff re-entry, tóm tắt hội thoại, source/embedding, Master Agent | `apps/worker/src/ai-agent/worker.ts`, `apps/worker/src/ai-agent/handlers/` |
| Chat worker | Gửi tin qua kênh, kiểm tra quota tin bot, ghi analytics `message:bot_received` theo tracking context | `apps/worker/src/chat/worker.ts`, `apps/worker/src/chat/handlers/send-flow-step.ts`, `apps/worker/src/integration/utils/message.ts` |
| Schedule worker | Quét auto-reply, auto-resume AI pause, quét bulk AI hand-over | `apps/worker/src/schedule/handlers/sweep-auto-reply-unreplied.ts`, `resume-expired-ai-pauses.ts` |
| Builder và public API | Cấu hình agent/provider/pause/router/handover; public procedure sinh CLI và MCP | `apps/builder/src/features/ai-agents/`, `ai-providers/`, `ai-pause/`, `decision-profiles/`, `integration-ai-handover/`, `workspaces/`, `automated-response/` |
| PostgreSQL và Redis | Bảng cấu hình/trạng thái, BullMQ, SimpleQueue, khóa, dedupe marker, provider health | `packages/database/src/schema/`, `packages/worker-config/src/queues/` |

## Luồng chính

Sơ đồ dưới đây là bức tranh tổng quan từ tin nhắn vào đến câu trả lời, bản nháp hoặc bàn giao; các mục con đi vào từng chặng.

```mermaid
sequenceDiagram
  autonumber
  participant KH as Khách hàng
  participant INT as Integration worker
  participant Q as Hàng đợi aiAgent
  participant AIW as AI agent worker
  participant CHAT as Hàng đợi chat
  participant NV as Nhân viên / Inbox

  KH->>INT: Tin nhắn vào qua webhook kênh
  INT->>INT: Lưu tin nhắn, xác định tuyến
  alt Hội thoại đang bật bot
    INT->>Q: processAutomatedResponse sau smart delay
  else Hội thoại đang tắt bot và tin có text
    INT->>Q: processHandoffReentry
    Q->>AIW: Phân loại quay lại bot
  end
  Q->>AIW: Một job cho hội thoại
  AIW->>AIW: Keywords rồi Search Products
  alt Keywords hoặc sản phẩm trả lời được
    AIW->>CHAT: Gửi text hoặc flow trả lời
  else Chưa ai trả lời
    AIW->>AIW: Kiểm tra AI pause
    alt AI bị tạm dừng
      AIW->>NV: Tạo AIDraft và chạy Default Reply
    else AI được phép
      AIW->>AIW: Global Router rồi AI agent mặc định
      AIW->>CHAT: Gửi câu trả lời AI
      opt AI hết lượt thử
        AIW->>NV: Default Reply, sau đó handoff và tin fallback
      end
    end
  end
  CHAT->>KH: Gửi tin nhắn qua kênh
```

### 1. Điểm vào và enqueue

Tin nhắn vào đi qua `processIncomingMessage` rồi `resolveIncomingTextRouting` (chi tiết webhook, lưu DB, story automation ở [inbound-messages.md](inbound-messages.md)):

- Hội thoại **đang bật bot** (`ensureActive`: `botEnabled = true`, hoặc `botResumeAt` đã qua thì tự bật lại) và tin có text hoặc media keyword → `automatedResponseService.enqueue`, tức `enqueueMessage`.
- Hội thoại **đang tắt bot** và tin có text → `enqueueHandoffReentry` (`processHandoffReentry` trên cùng queue `aiAgent`).
- Tin không có nội dung, hoặc media không khớp Keyword nào, không vào pipeline này; inbound ghi analytics fallback tương ứng.

`enqueueMessage` quyết định hai thứ trước khi đẩy job:

- **Media-only**: ảnh/video/audio không kèm text chỉ được xếp hàng khi có rule Keyword inbound khớp (kể cả điều kiện `containsImage`, `containsVideo`, `containsAudio`); nếu không, hàm trả `false` và AI không bao giờ trả lời một ảnh hay voice note trần. Lỗi tra Keyword cũng trả `false`.
- **Smart response delay**: workspace có `smartResponseDelaySeconds` (một trong 3, 5, 10, 15, 20, 30, 45, 60, 120, 180 giây), tin không khớp Keyword và có async responder (AI agent mặc định hoặc Global Router) → dùng đúng mức delay đó; mọi trường hợp còn lại (kể cả delay chưa cấu hình, tin khớp Keyword, chỉ có AI agent nhưng delay tắt) dùng timing mặc định của env (`AUTOMATED_RESPONSE_DELAY_SECONDS`/`AUTOMATED_RESPONSE_TTL_SECONDS`, mặc định 2 giây). Tin khớp Keyword vì vậy luôn được trả lời nhanh, không chờ smart delay.
- **Hai ghi để thành một enqueue**: `enqueueAutomatedResponseJob` vừa thêm job `processAutomatedResponse` vào queue `aiAgent`, vừa `rpush` message id vào SimpleQueue của cặp `(conversationId, contactInboxId)`. Job có `jobId = automated-response-<messageId>`; dedupe id là `automated-response:<conversationId>-<contactInboxId>:messages` với `ttl = delay`, `extend: true`, `replace: true`; TTL của SimpleQueue là `delay × 5000` giây. Nhờ `replace`/`extend`, các tin đến trong cùng cửa sổ được gộp về một job/khóa theo hội thoại và message id vẫn nằm trong danh sách chờ; `processPendingMessages` đọc toàn bộ danh sách đó.
- Lỗi ở nhánh live được log và bỏ qua (hàm vẫn trả `true`), job đã enqueue không bị rollback; nhánh sweep và handoff re-entry có cách xử lý lỗi riêng (xem bên dưới).

### 2. Thứ tự quyết định trong worker

`processAutomatedResponse` (`apps/worker/src/integration/handlers/automated-response/index.ts`) là nơi hợp nhất mọi nhánh. Sơ đồ dưới đây là thứ tự thực tế; nhánh nào trả lời xong thì dừng.

```mermaid
flowchart TD
  A["Job processAutomatedResponse"] --> B{"Workspace đang trong giờ hoạt động?"}
  B -->|"Không"| B1["Dừng, không trả lời hay tạo bản nháp"]
  B -->|"Có"| C{"botEnabled của hội thoại?"}
  C -->|"Tắt"| C1["Tạo AIDraft bot_off rồi dừng toàn chuỗi"]
  C -->|"Bật"| D["processPendingMessages: đọc tin chờ, thử Keywords inbound"]
  D -->|"handled"| D1["Gửi flow hoặc text của rule rồi kết thúc"]
  D -->|"noMatch"| E{"Search Products tìm được sản phẩm?"}
  E -->|"Có"| E1["Gửi sản phẩm rồi kết thúc"]
  E -->|"Không"| F{"AI pause resolver báo paused?"}
  D -->|"noEligibleMessage"| F
  F -->|"Có"| F1["Tạo AIDraft ai_paused, chạy Default Reply, ghi analytics rồi kết thúc"]
  F -->|"Không"| G{"Global Router khả dụng?"}
  G -->|"Không"| I
  G -->|"Có"| H["runGlobalRouter: khóa theo tin, đánh giá profile, chọn đích và dispatch"]
  H -->|"success, terminal, contention"| H1["Kết thúc"]
  H -->|"retryableFailure"| H2["Ném lỗi để BullMQ retry job"]
  H -->|"absent, invalid, noEligibleMessage, unavailable"| I{"Có AI agent mặc định?"}
  I -->|"Không"| I1["Chạy Default Reply hoặc ghi analytics no_ai_agent rồi kết thúc"]
  I -->|"Có"| J["replyByAI: chọn provider và sinh câu trả lời"]
  J -->|"responded"| J1["Đã gửi câu trả lời, kết thúc"]
  J -->|"pausedOrBotOff hoặc sideEffectStopped"| J2["Kết thúc, không fallback hay handoff"]
  J -->|"exhausted"| K["handleExhaustedAiTurn: Default Reply rồi handoff"]
```

Các chốt và hành vi cụ thể:

1. **Giờ hoạt động của workspace**: `workspaceService.isActiveNow` đọc `Workspace.isActive`, `startTime`, `endTime` theo timezone workspace. Ngoài giờ, job dừng trước khi làm gì — không trả lời, không tạo bản nháp. Đây là giờ của bot, khác với Working Hours dùng cho lịch AI pause và nhân viên.
2. **Công tắc bot**: `Conversation.botEnabled = false` dừng **toàn bộ** chuỗi (Keyword, flow, Default Reply, AI), nhưng nếu lượt là tin khách có nội dung, workspace có AI agent mặc định, quota tin bot chưa hết và kill switch đang tắt thì worker vẫn soạn một `AIDraft` với `reason = bot_off` để nhân viên dùng.
3. **Keywords inbound**: `processPendingMessages` lấy danh sách message id từ SimpleQueue, tìm các tin còn trong lookback (1 năm tính từ `contactInbox.lastMessageAt`), giữ lại tin có text hoặc media keyword, rồi duyệt các rule inbound đang bật theo thứ tự tạo. Rule khớp khi mọi `conditions` đúng (hoặc theo `keywords` kiểu `contains` cho rule cũ); flow không còn active/published bị bỏ qua và vòng lặp thử rule kế tiếp. Rule khớp đầu tiên có `flowId` sẽ enqueue `sendFlow` lên queue `integration`; có `text` sẽ áp spintax + biến liên hệ rồi enqueue `sendChatMessage` lên queue `chat`. Ngay khi một rule inbound khớp lần đầu trong lượt, hệ thống cộng điểm leaderboard `keywords` (kênh hỗ trợ) và đánh giá ads conversion `keywordMatched` (WhatsApp); hoạt động `keyword received` được ghi ngay trước khi dispatch rule đó. Sau khi xử lý xong, worker **xóa** SimpleQueue của hội thoại. Keywords cũng có loại rule `outbound` chạy ở chat worker khi tin gửi ra; trang này tập trung luồng inbound.
4. **Search Products**: chỉ chạy khi Keywords đã đọc lượt này và không khớp rule nào (`noMatch`) — tránh trả lời sản phẩm thứ hai sau một Keyword. Nếu cửa hàng bật `searchProducts` và tin nhắn nêu tên sản phẩm, bot gửi collection/carousel hoặc danh sách sản phẩm kèm nút mở shop qua queue `chat`; lỗi tìm kiếm được log và rơi xuống nhánh sau.
5. **AI pause**: một quyết định `resolveConversationAiPause` cho mỗi job, lấy sau Keywords/Search Products và trước cả hai điểm gọi model (Global Router và AI agent mặc định). Khi `paused = true`: không model nào được gọi, Global Router không được đánh giá, một `AIDraft` (`ai_paused`) được soạn nếu đủ điều kiện, và workspace Default Reply vẫn chạy; nếu Default Reply không chạy, analytics ghi event fallback `bot_response_fallback_ai_paused`. Chi tiết resolver ở [mục 4. AI pause](#4-ai-pause) và [docs/ai-pause.md](../../ai-pause.md).
6. **Global Router**: chỉ chạy khi chưa có nhánh nào trả lời, có trigger message, và tin là của khách với text chứa chữ/số. Sơ đồ và các nhánh lỗi ở [mục 7. Global Router](#7-global-router).
7. **AI agent mặc định**: `aiAgentService.findDefault` lấy agent có `isDefault = true` (cache 5 phút, invalidation khi ghi). Không có agent → chạy Default Reply flow (`Workspace.defaultReply` + tần suất `defaultReplyFrequency`); nếu flow không chạy được, ghi analytics fallback `no_ai_agent`.
8. **Sinh câu trả lời**: dựng lại context đúng như lượt AI thật (AI context, history, summary; tin chỉ có file thì thêm prompt mô tả file và giới hạn system function còn `image_reader`/`document_reader`), hiển thị typing, gọi `runAgentReply` → `replyByAI`. Lỗi không phải lỗi lưu tin được log và nuốt; chỉ lỗi storage (`isMessageStorageError`) được ném lại để BullMQ retry.

### 3. Sinh câu trả lời

**Chuỗi provider và model.** `replyByAI` lấy danh sách model từ `aiDefaultsService.resolveModels({ kind: "llm", override: agent.models })`: danh sách riêng của agent thắng, danh sách rỗng thì kế thừa `WorkspaceAiDefaults.llmModels` (xem [docs/ai-providers.md](../../ai-providers.md)). Danh sách được lọc provider health trước khi chạy: provider bị đánh dấu khóa sai bị bỏ qua ngay, provider lỗi 3 lần liên tiếp trong 15 phút bị bỏ qua 10 phút; nếu mọi provider đều bị loại, provider đầu tiên vẫn được thử để chuỗi không rỗng. Chuỗi thử tối đa **5 provider**.

- Mỗi provider được thử lại tại chỗ theo backoff cố định **5s → 30s → 90s** cho lỗi tạm thời (429, 5xx, timeout, mất kết nối, completion rỗng, JSON rich lỗi); lỗi vĩnh viễn (400/401/403/404/422, khóa sai, model không tồn tại) bỏ qua backoff và chuyển provider kế tiếp. Mỗi lần thử có budget 15 giây cho step/first chunk và 30 giây tổng; AI SDK `maxRetries` bị tắt để failover do chuỗi này kiểm soát.
- Giữa hai lần thử lại, trạng thái lượt được đọc lại: nếu nhân viên vừa trả lời (AI bị auto-pause), AI bị pause hoặc bot bị tắt thì chuỗi dừng với outcome `pausedOrBotOff` — không fallback, không handoff, không gửi thêm.
- Nếu một phần câu trả lời đã tới khách hoặc tool đã gây side effect (gửi tin, gọi flow, chạy action rule, ghi dữ liệu, gọi MCP), chuỗi không failover nữa (`sideEffectStopped`) để tránh trả lời hai lần.

**Prompt, tools và knowledge.** `runAIReply` dựng system prompt theo thứ tự:

- `Conversation Context: <summary>` (nếu có summary) rồi prompt sales profile (khi bật), prompt của agent với biến liên hệ đã thay, prompt action rule (khi có), sau đó là các guard tự động: tool output, chống bịa, knowledge-base, handoff policy, web search availability và định dạng rich response (khi agent bật `isRichResponse`). Prompt sales profile gồm 4 phần: vai trò/giọng điệu, mục tiêu + sản phẩm mục tiêu lấy giá trực tiếp từ catalog, quy tắc bắt buộc và trạng thái hội thoại hiện tại — chi tiết ở [docs/ai-agent-sales-profile.md](../../ai-agent-sales-profile.md).
- Tool được chọn theo tiền tố trong `AIAgent.tools`: `file:<id>` → tool `search_knowledge_base` trên các AI File đã embed; `fn:<id>` → AI Function (có thể tự gửi `outputMessage` hoặc kích hoạt flow); `mcp:<id>` → tool của MCP server; `sys:<id>` → các system function `connect_user_to_human`, `document_reader`, `image_reader`, `url_context`, `web_search`. Khi agent có action rule, tool `apply_ai_agent_actions` được thêm vào; lượt chỉ có file bị giới hạn system function còn reader tương ứng.
- Context hội thoại do `aiContextService` quản lý: history tối đa 100 tin (hard cap 150), lookback 365 ngày, summary tối đa 1000 ký tự; khi history vượt ngưỡng, một job `summarizeConversation` trên queue `aiAgent` được xếp hàng để tóm tắt lại. Context được lưu trong cache theo hội thoại và làm mới bằng các tin mới trong DB trước mỗi lượt.
- Knowledge từ AI File: file được chia chunk, embed và lưu; lúc trả lời, `search_knowledge_base` embed câu truy vấn rồi tìm các chunk tương đồng (có ngưỡng similarity). Nội dung khách gửi dạng URL hoặc tài liệu (PDF/DOCX) đi qua `url_context`/`document_reader` → `AIConversationSource` + embedding → trả snippet/summary cho model.
- Agent có thể giao tiếp với khách theo ba cách: stream text thường (từng phần gửi ngay qua `sendMessageAndWait`), rich response (`handleRichAIReply`: card/button/ảnh, text trích ra vẫn phải qua sales guard), hoặc gọi tool `connect_user_to_human` để bàn giao. AI Function có thể tự gửi tin trực tiếp; khi đó tracking context gắn vào tin đầu tiên và `usedFallbackText` không được đặt.

**Gửi và analytics.** `sendMessageAndWait` enqueue `sendChatMessage` lên queue `chat` rồi chờ có giới hạn; chat worker kiểm tra quota tin bot trước khi gửi, thực hiện gửi qua kênh và phát `message:bot_received` từ tracking context (chỉ ở phần gửi đầu tiên): `responseType = ai_agent` (hoặc `flow`/`automated_response`), `routeType = agent` (hoặc `flow`), `aiProvider`, `latency`, `triggerType` và metadata fallback nếu có. Lỗi gửi ở chat handler phát event `hasResponse = false` với `triggerType` hậu tố `_failed`. Toàn bộ đường gửi và ưu tiên hàng đợi nằm ở [outbound-campaigns.md](outbound-campaigns.md).

**Khi AI không trả lời được.**

- Nếu một provider có tool activity nhưng không có text và không có side effect, chuỗi thử provider kế tiếp; sau khi hết provider, `runAIReplyFallback` chạy Default Reply flow, hoặc gửi câu hỏi làm rõ mặc định (`helpTexts.fallbackLookup`) nếu flow bị `skipped`; nếu flow bị `throttled`, bot im lặng để không gửi chồng. Nhánh này không áp dụng khi caller là Global Router (`callerOwnsFallback`).
- Nếu toàn bộ provider và retry thất bại mà chưa có side effect, outcome là `exhausted` và worker gọi `handleExhaustedAiTurn`: Default Reply được thử trước; chỉ khi không `triggered` mới handoff cho người (`reason = ai_all_retries_failed`), gửi tin fallback cho khách, ghi chú nội bộ `ai_error` và ghi analytics. Tin fallback dùng tiếng Anh nếu `Workspace.language` bắt đầu bằng `en`, còn lại dùng tiếng Việt; agent bật sales profile dùng `handoffMessage` của profile.
- Nếu trigger message không tìm thấy trong lookback 7 ngày, worker ghi cảnh báo và bỏ qua Global Router; các nhánh còn lại vẫn chạy theo context hiện có.

### 4. AI pause

Một resolver duy nhất (`aiPauseService.resolve`) trả lời câu hỏi "AI có được trả lời hội thoại này không, vì sao, và khi nào tự hết". Cùng một câu trả lời được dùng bởi worker và public API/UI, nên inbox badge và hành vi thực tế không lệch nhau. Thứ tự ưu tiên:

```mermaid
flowchart TD
  S["resolveConversationAiPause"] --> K{"Kill switch của workspace bật?"}
  K -->|"Có"| KR["paused: kill_switch, không có resumeAt"]
  K -->|"Không"| W{"Lịch working-hours đang là nguồn pause?"}
  W -->|"Có"| WR["paused: schedule, resumeAt là cuối hoặc đầu cửa sổ"]
  W -->|"Không"| C{"Trạng thái riêng của hội thoại"}
  C -->|"indefinite, timed còn hạn, staff_reply còn hạn"| CR["paused: conversation"]
  C -->|"running_override"| RUN["paused: false"]
  C -->|"không có hoặc đã hết hạn"| CH{"Kênh có defaultMode?"}
  CH -->|"paused"| CHR["paused: channel_default"]
  CH -->|"running"| OK["paused: false"]
  CH -->|"Không có"| WS{"Workspace default là paused?"}
  WS -->|"Có"| WSR["paused: workspace_default"]
  WS -->|"Không"| OK
```

| Ưu tiên | Nguồn | Pause khi | `resumeAt` |
| --- | --- | --- | --- |
| 1 | `kill_switch` | công tắc workspace đang bật | `null` — chỉ người tắt |
| 2 | `schedule` | lịch working-hours theo hướng `pause_during_hours` (mặc định) hoặc `pause_outside_hours` | cuối cửa sổ đang mở hoặc lần mở kế tiếp |
| 3 | `conversation` | trạng thái riêng của hội thoại (`indefinite`, `timed`, `staff_reply` còn hạn) | `aiPausedUntil` hoặc `null` |
| 4 | `channel_default` | row cấu hình của kênh có `defaultMode = paused` | `null` |
| 5 | `workspace_default` | kênh không có row và workspace `defaultMode = paused` | `null` |

- **Kill switch** chỉ bật/tắt ở cấp workspace, ghi audit, đọc qua cache 5 phút; nó chặn cả việc soạn `AIDraft`.
- **Schedule** dùng `WorkingHours` của workspace (timezone workspace, có date override/holiday/DST); kênh có thể override `workingHoursId` và `scheduleDirection`; ca qua đêm bị từ chối khi ghi; resolver quét tối đa 14 ngày tới cho cửa sổ kế tiếp.
- **Trạng thái hội thoại** (`Conversation.aiPauseMode`): `indefinite` (chờ người resume), `timed` (hết hạn thì tự hết, chỉ cần đọc), `staff_reply` (như `timed` nhưng mỗi tin nhân viên đẩy `aiPausedUntil` ra sau), `running_override` (người chủ động resume; thắng cả hai default nhưng thua kill switch và schedule). Một pause `timed`/`staff_reply` đã quá hạn được đọc như không có trạng thái, không cần ghi gì để gỡ.
- **Nhân viên trả lời** (từ Inbox, kể cả "send flow", hoặc echo từ app gốc của kênh được phân loại là staff thật) gọi `aiPauseService.recordStaffReply`: mặc định bật (30 phút); `0` phút nghĩa là `indefinite`; mỗi tin mới đẩy mốc ra sau. Thao tác này **không** thay đổi `botEnabled`/`botResumeAt` và không phát `conversation:transferred_to_human`.
- **Auto-resume**: job `resumeExpiredAiPauses` chạy mỗi phút tại giây :12, xử lý các row `timed`/`staff_reply` đã hết hạn theo từng page 200 row, tối đa 5 page mỗi lượt, bằng update có guard theo `workspaceId` và điều kiện mode/instant; `indefinite` và `running_override` không bao giờ tự resume. Job không gửi tin, chỉ đổi trạng thái để badge và resolver phản ánh ngay.
- **Khi pause**: Keyword, flow, product reply, trigger, webhook và analytics đã chạy trước gate vẫn giữ nguyên. AI không được gọi ở cả Global Router và agent mặc định. Với lượt khách có nội dung, `composePausedDraft` soạn `AIDraft` qua `generateAIReplyText` (tools bị tắt) dùng đúng context và model list của tuyến trả lời; một row cho mỗi `(workspace, conversation, triggerMessage)`, job retry tìm thấy row cũ và không gọi model lần hai. Draft cũ đang `pending` bị chuyển `skipped` (`new_customer_message`, `staff_replied`, `conversation_closed`, `ai_resumed`, `dismissed`) khi có lượt mới hơn hoặc khi hội thoại đổi trạng thái; draft terminal không bao giờ được đánh thức lại.
- **`bot_off`** khác `ai_paused`: khi bot tắt, toàn bộ chuỗi tự động hoá dừng, chỉ còn `AIDraft` (`reason = bot_off`) nếu đủ điều kiện; kill switch vẫn chặn bản nháp này.

Chi tiết đầy đủ, danh sách API/CLI và audit ở [docs/ai-pause.md](../../ai-pause.md).

### 5. Sales guard

Khi `AIAgent.salesProfile.enabled = true`, câu trả lời không được stream ngay mà được buffer toàn bộ rồi đưa qua `evaluateSalesGuard`; chế độ rich cũng trích text từ card/button để chấm guard trước khi gửi. Prompt sales profile được ghép trước prompt gốc, handoff policy được thay bằng policy sales, và tool `sendMessage` trực tiếp bị bỏ khỏi toolset để output tool quay lại model rồi đi qua guard.

```mermaid
flowchart TD
  A["Câu trả lời AI đã sinh xong, chưa gửi"] --> B{"Sales profile đang bật?"}
  B -->|"Không"| Z["Gửi câu trả lời trực tiếp"]
  B -->|"Có"| C{"connect_user_to_human đã chạy?"}
  C -->|"Có"| H0["Gửi handoffMessage, outcome handoff"]
  C -->|"Không"| D["T1: kiểm tra giá và % theo sản phẩm mục tiêu"]
  D --> E["T2: judge có thời hạn 4 giây, lỗi thì fail-open"]
  E --> F{"Khách hỏi người, khớp handoffTriggers, hoặc câu trả lời đúng handoffMessage?"}
  F -->|"Có"| H1["Gửi handoffMessage trước, rồi handoffExecutor, reason sales_profile_human_request"]
  F -->|"Không"| G["Cập nhật salesState và offTopicStreak"]
  G --> I{"offTopicStreak đạt giới hạn?"}
  I -->|"Có"| H2["Gửi handoffMessage trước, rồi handoffExecutor, reason sales_profile_off_topic"]
  I -->|"Không"| J{"T1 lỗi, câu trả lời tự nhận là bot, hoặc T2 báo lệch?"}
  J -->|"Không"| Z1["Gửi câu trả lời, outcome passed"]
  J -->|"Có"| K["Rewrite đúng một lần"]
  K --> L{"Bản rewrite đạt T1 và không lộ bot?"}
  L -->|"Có"| Z2["Gửi bản rewrite, outcome rewritten"]
  L -->|"Không"| Z3["Gửi câu fallback cố định, outcome fallback"]
```

- **T1** không gọi model: trích mọi token tiền và % trong câu trả lời (VND, USD, `1tr99`, `500k`, `20%`...) rồi so với tập hợp cho phép dựng từ sản phẩm mục tiêu active và biến thể đang bật (giá, giá sau giảm, số tiền giảm, % giảm) với dung sai ±0,5%. Token lạ → lỗi `invented_price`.
- **T2** dùng chính model của agent, `temperature = 0`, `maxOutputTokens = 1024`, timeout 4 giây, trả `{ onTopic, inRole, customerAskedForHuman, matchedHandoffTrigger, stage, mentionedProductIds }`. Judge lỗi hoặc quá hạn được log và fail-open về T1.
- **Handoff ngay** khi khách hỏi người và `handoverOnHumanRequest` bật, hoặc khớp `handoffTriggers` (luôn có hiệu lực bất kể toggle), hoặc câu trả lời đúng bằng `handoffMessage` (phòng khi judge lỗi); `handoffMessage` được gửi **trước** rồi mới gọi `handoffExecutorService`.
- **Rewrite tối đa một lần** khi T1 lỗi, câu trả lời tự nhận là AI/bot, hoặc T2 báo `inRole = false`/`onTopic = false`; bản rewrite chỉ được kiểm T1 và bot self-disclosure lại. Không đạt thì gửi câu fallback cố định dựng từ profile và sản phẩm ưu tiên 1, không lộ bot.
- **Off-topic** tăng `offTopicStreak`; đạt `offTopicLimit` thì gửi `handoffMessage` và handoff (`sales_profile_off_topic`). State hội thoại (`additionalAttributes.salesState`) lưu `stage`, `pitchedProductIds`, `offTopicStreak`, `profileVersion`; tự reset khi `profileVersion` của agent thay đổi.
- Mỗi outcome phát đúng một `message:bot_received` với `hasResponse = true` và `metadata.salesGuardOutcome`; tool handoff đã chạy thì guard chỉ gửi waiting message (`sales_profile_tool_handoff`), không gọi judge/rewrite.
- Profile không chứa giá/giảm giá; mọi giá lấy trực tiếp từ `Product`/`ProductVariant` active lúc chạy. Giới hạn schema (số sản phẩm mục tiêu, forbidden topics, handoff message...) và API huấn luyện sales profile nằm ở [docs/ai-agent-sales-profile.md](../../ai-agent-sales-profile.md).

### 6. Bàn giao cho người và quay lại bot

Các nguồn bàn giao cho người (`handoffExecutorService.execute`):

- Tool `connect_user_to_human` của AI (`source: ai_system_tool`).
- Action rule `transfer_to_human` khi model gọi `apply_ai_agent_actions` (`ai_system_tool`).
- Sales guard (`automated_response`) — lý do `sales_profile_human_request` hoặc `sales_profile_off_topic`.
- Global Router với đích `user` hoặc `team` (`global_router`); đích `user` phải là thành viên workspace và đang trong ca (`isUserOnShift`), nếu không sẽ resolve `unavailable` trước khi handoff để chạy route fallback.
- AI hết lượt thử (`automated_response`, lý do `ai_all_retries_failed`) — sau khi Default Reply không chạy.
- Hand-back từ AI của kênh khi bật `pauseBotWaitingForStaff` (`thread_control_handback`), xem mục dưới.

```mermaid
flowchart TD
  A["Nguồn bàn giao cho người"] --> B["handoffExecutorService.execute"]
  B --> C{"botEnabled còn bật?"}
  C -->|"Không"| C1["alreadyHandedOff, không gửi thêm"]
  C -->|"Có"| D["Atomic: botEnabled=false, botResumeAt=now+24h, mở lại waiting window nếu nguồn yêu cầu"]
  D --> E["Huỷ quick-reply follow-up, best effort"]
  E --> F["Phát trigger conversationTransferredToHuman và analytics conversation:transferred_to_human"]
  F --> G["Rule workspace phản ứng: gán hội thoại, thông báo..."]
  G --> H["Khách nhắn lại"]
  H --> I{"Bot đã bật lại chưa?"}
  I -->|"Rồi, do botResumeAt hết hạn hoặc người bật lại"| L["ensureActive bật bot, phát conversationTransferredToBot, tin vào automated response"]
  I -->|"Chưa"| J["processHandoffReentry"]
  J --> K{"Rule transfer_to_bot khớp và bằng chứng hợp lệ?"}
  K -->|"Có"| M["Bật bot, chuyển tiếp chính tin đó vào automated response"]
  K -->|"Không"| N["Chuyển tiếp tin vào nhánh bot_off: chỉ tạo AIDraft, không gửi"]
```

- **Idempotency**: `handOffIfBotEnabled` là update có điều kiện `botEnabled = true`, đồng thời là cổng chống trùng — worker thứ hai nhận `alreadyHandedOff` và không gửi thêm fallback hay notice. Mặc định handoff đặt `botResumeAt = now + 24 giờ`; thao tác tắt bot thủ công từ UI/API đặt `botResumeAt = null` (ở trạng thái tắt cho tới khi có người bật lại). Khi bot được bật lại (tự động lúc `ensureActive` hoặc qua API `POST /v1/conversations/{id}/enable-bot`), hệ thống phát trigger `conversationTransferredToBot` và analytics `conversation:transferred_to_bot`.
- **Waiting window**: nguồn phản ứng với tin khách truyền `reopenUnansweredHumanReplyWindow: true` để mở lại cửa sổ chờ phản hồi và bắt đầu SLA; handoff do thao tác thủ công hoặc hand-back không mở lại. Chi tiết ở [docs/working-hours.md](../../working-hours.md).
- **Nhân viên trả lời**: mọi tin gửi từ Inbox (kể cả send flow) đi qua `createOutgoing` → `recordAgentReply`: (1) gọi `aiPauseService.recordStaffReply` nếu auto-pause bật (khiến AI bị pause theo `staff_reply`), (2) đóng waiting window và phát `agent:replied` cho analytics thời gian phản hồi (best-effort, không chặn đường gửi). Tin gửi bằng workspace token/API không phát `agent:replied` nhưng vẫn claim waiting window.
- **Quay lại bot**: khi bot đang tắt và khách gửi text, inbound định tuyến sang `processHandoffReentry` (không đi qua debounce, job id `handoff-reentry-<messageId>`, dedupe 5 phút, khóa distributed theo hội thoại 90 giây). Job không gửi tin cho khách; nó lấy AI agent mặc định, chọn các rule có **đúng một action** kiểu `transfer_to_bot` (tối đa 20 rule/agent), gọi classifier bằng model `classify` (mặc định workspace, fallback danh sách model của agent) để chọn tối đa một rule kèm hai trích dẫn `whenEvidence`/`returnToBotEvidence`; worker tự kiểm tra trích dẫn phải là chuỗi con thật của tin khách và có ít nhất 8 ký tự có nghĩa. Chỉ khi hợp lệ mới chạy `transfer_to_bot` (bật bot, phát `conversationTransferredToBot`) rồi **chuyển tiếp chính tin đó** vào automated response để AI trả lời. Mọi nhánh không khớp/thiếu bằng chứng/lỗi provider đều chuyển tiếp tin vào nhánh `bot_off` (chỉ tạo `AIDraft`); nếu rule không tồn tại hoặc không tìm thấy agent mặc định, job kết thúc không có reply. Lưu ý: `processHandoffReentry` chỉ chạy khi `botEnabled = false`; bot đã bật thì tin đi thẳng vào automated response.
- **Hand-back và take-back với AI của kênh (Messenger)**: bảng `AIHandoverSettings` cấu hình theo từng Page, gồm bật/tắt + lịch giờ, `gotoFlowId`, `returnMessage`, `pauseBotWaitingForStaff`, và trạng thái "Apply to all customers". Khi Meta AI trả thread về (`control_passed` từ app AI) lúc automation đang bật: chạy flow `gotoFlowId` (nếu flow không chạy được thì gửi `returnMessage`), và nếu `pauseBotWaitingForStaff` bật thì gọi `handoffExecutorService` để tắt bot chờ nhân viên. Khi automation đã cấu hình nhưng **không** đang chạy, tin khách đến từ thread do AI agent giữ (standby) sẽ xếp `aiHandoverTakeBack`: job kiểm tra lại chủ thread, `take` thread ở đúng phiên bản đã xếp hàng rồi replay tin như một owner delivery để bot trả lời; lỗi kênh không thể retry được thì log và bỏ qua. Chỉ kênh có policy AI hand-over (hiện là `messenger`) mới hỗ trợ; nền tảng thread control và các trạng thái `owned`/`standby`/`idle` nằm ở [docs/whatsapp-conversation-routing.md](../../whatsapp-conversation-routing.md).

### 7. Global Router

Global Router là một Decision Profile được đánh dấu là Global Router của workspace, gắn với một **Decision Connection** (AI Router endpoint + model riêng), không dùng chung danh sách model của AI Providers. Profile khai báo một câu hỏi dạng `choice`, `score` hoặc `noul` (TRUE/FALSE), ngưỡng tin cậy, danh sách route tới đích `flow`, `aiAgent`, `user` hoặc `team`, một đích `fallback` bắt buộc, và tùy chọn metadata mapping ghi vào custom field của liên hệ.

- `globalRouterService.findEnabledForWorkspace` trả `absent` (không có profile), `invalid` (profile tắt, connection tắt/model không còn trong catalog, config sai schema) hoặc `usable`.
- `runGlobalRouter` khóa distributed theo `global-router:<workspaceId>:<conversationId>:<messageId>` (không retry khi đang bận → `contention`). `decisionEvaluationService.evaluateInboundMessage` khóa riêng theo `sha256(workspaceId:profileId:messageId)` và gửi câu hỏi kèm text khách (đánh dấu untrusted data) tới Decision Connection.
- Kết quả: `answer` → `resolveRoute` (choice theo giá trị; score theo khoảng `from..to`; noul: `probabilityTrue >= trueMinimum` là TRUE, `<= falseMaximum` là FALSE, ở giữa là `thresholdUnmet`). Không có route/ngưỡng không đạt → dùng đích fallback. Metadata mapping ghi custom field (lỗi ghi → dùng fallback).
- Dispatch: `flow` → enqueue `sendFlow`; `user`/`team` → kiểm tra tồn tại và ca làm việc của user, gọi `handoffExecutorService`, gán hội thoại nếu chưa có người nhận (`claimAssignmentIfUnassigned`, lỗi gán sau handoff chỉ được log); `aiAgent` → `runAgentReply` với agent đích (context chỉ gồm tin hiện tại, `callerOwnsFallback = true`).
- Lỗi: đích primary không khả dụng/lỗi → dispatch đích fallback; primary `aiAgent` bị `exhausted` → coi là đích thất bại và thử fallback; fallback `aiAgent` bị `exhausted` → gọi `handleExhaustedAiTurn` (Default Reply rồi handoff) và kết thúc; evaluation ném lỗi → log provider error, thử fallback. `retryableFailure` từ primary/fallback được trả về cho worker cha ném lỗi để job retry; `contention` dừng job (worker khác đang xử lý). Mọi nhánh `invalid`/`absent`/`noEligibleMessage`/`unavailable` rơi xuống AI agent mặc định; analytics ghi `fallbackReason` tương ứng (`global_router_config_invalid`, `global_router_destination_failed`, `global_router_destination_unavailable`, `global_router_no_route`, `global_router_provider_failed`, `global_router_threshold_unmet`, `global_router_fallback_failed`).
- Đích `user` ngoài ca được coi là `unavailable` **trước** khi handoff (handoff không thể hoàn tác); đích `team` không bị kiểm tra ca. Chi tiết ca làm việc ở [docs/working-hours.md](../../working-hours.md).

### 8. Auto-reply cho hội thoại chưa được trả lời

Workspace có công tắc `autoReplyUnrepliedEnabled` (mặc định tắt) và cửa sổ lookback `autoReplyUnrepliedWindowHours` (1–168 giờ, mặc định 24), sửa ở AI Agents hoặc qua `workspaceSettings.update` (`/v1/workspace/settings`). Khi tắt, job định kỳ không đọc hội thoại nào.

- Job `sweepAutoReplyUnreplied` chạy cron `*/5 * * * *` trên schedule worker, khóa distributed `schedule:sweep-auto-reply-unreplied` và cờ re-entrancy cục bộ. Mỗi workspace bật công tắc, quét tin mới nhất trước theo page 50, tối đa 500 candidate và tối đa 50 hội thoại được enqueue mỗi lượt quét.
- Candidate là tin **mới nhất** (không tính activity, chưa xoá) của hội thoại, là tin `incoming` của `contact`, cũ hơn 2 phút (không đua với luồng live) và mới hơn `now - windowHours`; hội thoại phải chưa archive. Vì "mới nhất" được xét trong cùng query, một tin bot/người/API gửi sau tin khách tự loại hội thoại.
- Bỏ qua và đếm: tin không có text và không phải `refLink` (`skippedNoText`), `botEnabled = false` (`skippedBotOff`), AI pause đang pause (`skippedPaused`), marker đã tồn tại (`skippedDuplicate`). Marker Redis `SET NX` `auto-reply-unreplied:<workspaceId>:<messageId>` được ghi **trước** khi enqueue với TTL `max(windowHours, 24h) + 1h`; enqueue lỗi thì giữ marker (mỗi tin chỉ thử một lần trong TTL, không quay vòng vô hạn).
- Enqueue dùng đúng `enqueueAutomatedResponseJob` của luồng live, với delay 0, dedupe TTL bằng TTL marker và SimpleQueue TTL 1 giờ; job id và dedupe key giống hệt nên một tin đang có job live sẽ không bị nhân đôi. Vì chỉ re-queue job, mọi chốt (bot switch, AI pause, Keyword, retry, fallback, handoff) vẫn được kiểm tra lại khi job chạy; không có đường gửi mới nào.
- Một dòng log có cấu trúc mỗi lượt quét có quét gì đó: `{ workspaces, scanned, skippedBotOff, skippedPaused, skippedDuplicate, skippedNoText, enqueued }`.

Chi tiết query, bảng gating và giới hạn ở [docs/auto-reply-unreplied.md](../../auto-reply-unreplied.md).

## Nhánh, lỗi và idempotency

| Tình huống | Hành vi |
| --- | --- |
| Tin media-only không khớp Keyword | Không vào pipeline; `enqueueMessage` trả `false`; inbound không gửi gì. Voice note chỉ được rule có `containsAudio` trả lời. |
| Rule Keyword có flow không còn published | Bỏ qua rule và thử rule kế tiếp; không gửi text của rule đó. |
| Keyword đã trả lời | Job kết thúc; Search Products, Global Router, AI agent và Default Reply không chạy. |
| AI pause / bot off / kill switch | Không gọi model; `AIDraft` tùy điều kiện; Default Reply vẫn chạy khi pause; kill switch chặn cả draft. |
| Nhân viên trả lời giữa lúc AI đang retry provider | `isReplyTurnStillActive` đọc lại hội thoại sau mỗi backoff; chuỗi dừng (`pausedOrBotOff`), không fallback/handoff/gửi thêm. `handleExhaustedAiTurn` kiểm tra lại lần nữa trước khi xử lý. |
| Provider lỗi tạm thời | Retry cùng provider 5s/30s/90s; hết lượt mới chuyển provider; tối đa 5 provider. Provider bị loại bởi health sẽ không được gọi. |
| Provider lỗi vĩnh viễn | Bỏ backoff, chuyển provider kế tiếp. |
| Một phần câu trả lời đã gửi / tool đã gây side effect | Không failover, không fallback flow/handoff; outcome `sideEffectStopped` hoặc `responded` nếu câu trả lời đã hoàn chỉnh. |
| Mọi provider exhausted, chưa có side effect | `handleExhaustedAiTurn`: Default Reply trước; không chạy được thì handoff + tin fallback + notice nội bộ `ai_error` (`sourceId` cố định để retry không nhân đôi), analytics một lần. |
| Global Router đang bận khóa / config sai / đích không khả dụng | `contention` dừng job; `invalid` ghi analytics rồi rơi xuống AI agent mặc định; đích lỗi thử fallback; fallback lỗi có thể ném retry hoặc rơi xuống default agent tùy trạng thái. |
| Handoff trùng do job retry/worker khác | `handOffIfBotEnabled` chỉ thành công một lần; worker khác nhận `alreadyHandedOff` và không gửi thêm tin/notice. |
| Default Reply bị throttle | `throttled` không gửi chồng; ở nhánh AI exhausted, `throttled` được xử lý như không chạy flow → handoff. |
| Hai draft AI cho cùng một lượt khách | Unique `(workspaceId, conversationId, triggerMessageId)`; job retry thấy row cũ và bỏ qua (`already_drafted`); draft cũ hơn bị `skipped` với `new_customer_message` trong giao dịch có khóa theo hội thoại. |
| Sweep trùng tin hoặc enqueue lỗi | Marker trước enqueue; marker hit → `skippedDuplicate`; enqueue lỗi giữ marker và không thử lại trong TTL. |
| Handoff re-entry không khớp / provider lỗi | Chuyển tiếp tin vào nhánh `bot_off`; không trả lời khách; outcome được log (`no_match`, `provider_unavailable`, `no_eligible_rule`, `no_default_agent`...) và analytics fallback cho các outcome lỗi. |
| Take-back / hand-back của kênh | Take-back có job id theo tin (`ai-takeback-<messageId>`), replay id riêng, 5 lần thử backoff; kiểm tra phiên bản thread để sự kiện mới hơn thắng; hand-back dùng job id theo event nên không chạy flow hai lần. |
| Workspace bị chặn / không hoạt động | `isBlockedWorkspace` cho worker trả về ngay không retry; ngoài giờ hoạt động `processAutomatedResponse` dừng trước khi xử lý. |
| Quota tin bot hết | Chat worker bỏ qua job gửi bot (không retry) và ghi nhận lỗi gửi cho tin đã có row hoặc comment event; việc soạn `AIDraft` cũng dừng sớm khi quota hết. |
| Lỗi storage khi ghi tin | `processAutomatedResponse` ném lại để BullMQ retry (các lỗi khác chỉ log). |

## Dữ liệu và trạng thái

**Bản ghi và cấu hình chính**

| Dữ liệu | Vai trò |
| --- | --- |
| `AIAgent` | Prompt, tools tiền tố `file:`/`fn:`/`mcp:`/`sys:`, `models`, `isDefault`, `isRichResponse`, `maxOutputTokens`, `temperature`, `actionRules`, `salesProfile` + `salesProfileVersion`. |
| `AIAgentProviderModels`, `WorkspaceAiDefaults` | Danh sách model của agent; hai danh sách mặc định workspace `classifyModels`/`llmModels` để kế thừa khi agent để trống. |
| `AIAgentSalesProfileVersion`, `AIAgentTrainingMessage` | Lịch sử phiên bản sales profile (append-only) và hội thoại huấn luyện. |
| `AutomatedResponse` | Rule Keyword inbound/outbound (`keywords`, `conditions`, `flowId`/`text`, `type`, `status`). |
| `Conversation` | `botEnabled`, `botResumeAt`, `aiPauseMode`, `aiPausedUntil`, `aiPausedAt`, `aiPausedByUserId`, `additionalAttributes.salesState`, `awaitingHumanReplySince`, `aiContextLastMessageId`. |
| `AIPauseSettings` | Một row workspace và tối đa một row mỗi kênh; cột nullable để kênh kế thừa workspace; giá trị mặc định nằm trong `AI_PAUSE_DEFAULTS` (staff reply auto-pause bật, 30 phút; schedule `pause_during_hours`; default `running`). |
| `AIDraft` | Bản nháp AI khi pause/bot off; trạng thái `pending` → `used`/`edited`/`skipped`; `skipReason` gồm `staff_replied`, `new_customer_message`, `dismissed`, `conversation_closed`, `ai_resumed`. |
| `DecisionProfile`, `DecisionConnection` | Profile Global Router (câu hỏi, routes, fallback, metadata mapping) và kết nối AI Router + model. |
| `AIHandoverSettings`, `AIHandoverBulkRun` | Cấu hình AI hand-over theo Page (enabled, schedule, `gotoFlowId`, `returnMessage`, `pauseBotWaitingForStaff`, apply-to-all) và trạng thái chạy bulk. |
| `AIFile`, `AIEmbedding`, `AIConversationSource`, `AIConversationEmbedding` | Knowledge base và nguồn context hội thoại (URL/tài liệu) đã chia chunk/embed. |
| `Workspace` | `isActive`, `startTime`, `endTime`, `timezone`, `defaultReply`, `defaultReplyFrequency`, `smartResponseDelaySeconds`, `autoReplyUnrepliedEnabled`, `autoReplyUnrepliedWindowHours`, `language`. |

**Trạng thái hội thoại và điều kiện AI**

- `botEnabled`/`botResumeAt`: công tắc bot; khi tắt, `ensureActive` chỉ tự bật lại nếu `botResumeAt` đã qua. `handOffIfBotEnabled` đặt 24 giờ; tắt thủ công đặt `null`.
- `aiPauseMode`/`aiPausedUntil`: trạng thái AI riêng, độc lập với bot; các mode `indefinite`, `timed`, `staff_reply`, `running_override` (xem mục AI pause). `running_override` thắng cả hai default nhưng thua kill switch và schedule.
- `additionalAttributes.salesState`: `{ stage, pitchedProductIds, offTopicStreak, profileVersion }`; được cập nhật bằng `jsonb_set` theo `workspaceId`/`conversationId` để không ghi đè các key khác như `challenge`.
- `additionalAttributes.challenge`: do luồng challenge dùng; chặn handoff re-entry và các luồng khác khi đang chờ câu trả lời.
- `awaitingHumanReplySince`/`awaitingHumanReplyClosedAt`: waiting window cho response time; handoff phản ứng với tin khách sẽ mở lại, nhân viên trả lời đóng lại.

**Khóa, hàng đợi và Redis**

| Khóa / hàng đợi | Ý nghĩa |
| --- | --- |
| `aiAgent` queue — `processAutomatedResponse` | Job xử lý một tin/lượt hội thoại; `jobId = automated-response-<messageId>`. |
| `aiAgent` queue — `processHandoffReentry` | Phân loại quay lại bot; `jobId = handoff-reentry-<messageId>`, dedupe 5 phút. |
| SimpleQueue `automated-response:<conversationId>-<contactInboxId>:messages` | Danh sách message id chờ; TTL `delay × 5000` giây; bị xóa sau khi `processPendingMessages` xử lý. |
| BullMQ dedupe `automated-response:<conversationId>-<contactInboxId>:messages` | Gộp các enqueue trong cửa sổ delay (`ttl = delay`, `extend`, `replace`). |
| `integration` queue — `sendFlow` | Flow từ Keyword, Default Reply, Global Router, AI Function/action rule. |
| `chat` queue — `sendChatMessage` / `sendFlowMessage` | Gửi tin trả lời; chat worker kiểm tra quota tin bot và ghi analytics. |
| `schedule` queue — `sweepAutoReplyUnreplied` | Quét tin chưa được trả lời mỗi 5 phút. |
| `schedule` queue — `resumeExpiredAiPauses` | Chốt các pause `timed`/`staff_reply` hết hạn mỗi phút tại giây :12. |
| Marker `auto-reply-unreplied:<workspaceId>:<messageId>` | Chống enqueue lại trong TTL `max(windowHours, 24h) + 1h`. |
| Khóa `global-router:<workspaceId>:<conversationId>:<messageId>` | Tuần tự hóa một lượt Global Router; lock lease tính theo thời gian tối đa của chuỗi provider + 15 giây. |
| Khóa `schedule:sweep-auto-reply-unreplied`, `schedule:resume-expired-ai-pauses` | Đảm bảo chỉ một worker chạy mỗi job định kỳ. |
| `ai-provider-health:<workspaceId>:<providerKey>` | Trạng thái loại provider (Redis, TTL 10 phút cho lỗi tạm thời; lỗi khóa sai không hết theo thời gian). |
| Redis context hội thoại (`aiContextService`) | History + summary đã chọn cho lượt kế tiếp; gắn với model list và marker message. |

**Tín hiệu analytics chính**

- `message:bot_received`: phát ở chat handler khi gửi thành công/thất bại, hoặc bởi worker khi không có câu trả lời (fallback `no_ai_agent`, `ai_paused`, Global Router, handler error...). Trường chính: `hasResponse`, `responseType`, `routeType`, `result`, `aiProvider`, `metadata.latency`, `fallbackReason`, `salesGuardOutcome`, `triggerContext`.
- `conversation:transferred_to_human` / `conversation:transferred_to_bot`: ghi khi handoff/bật lại bot, kèm `handoffReason`/`triggerContext`; đồng thời phát trigger event cùng tên cho rule workspace.
- `agent:replied`: phát khi nhân viên (người dùng) trả lời qua Inbox, dùng cho thống kê thời gian phản hồi; best-effort, ngoài đường gửi.

## Ghi chú vận hành

**Cấu hình ở đâu**

| Cần cấu hình | Vị trí |
| --- | --- |
| AI agent mặc định, prompt, tools, model, action rules, rich response, Sales Training | AI Agents (`/space/{workspaceId}/ai-agents`); agent có tab **Sales Training** và cấu hình action rule. |
| Knowledge base, AI Function, MCP server | AI Files (`/space/{workspaceId}/ai-files`), AI Functions (`/space/{workspaceId}/ai-functions`), AI MCP Servers (`/space/{workspaceId}/ai-mcp-servers`). |
| AI provider và model mặc định Classify/LLM | Settings → AI Providers (`/space/{workspaceId}/settings/ai-providers`); xem [docs/ai-providers.md](../../ai-providers.md). |
| AI pause: kill switch, rule workspace, override theo kênh, lịch | Settings → AI pause (`/space/{workspaceId}/settings/ai-pause`); lịch working-hours tạo ở Settings → Inbox Teams → Working Hours (`/space/{workspaceId}/settings/inbox-teams/working-hours/[workingHoursId]`). |
| Keywords inbound/outbound | Keywords (`/space/{workspaceId}/automated-responses`). |
| Default Reply flow và tần suất; giờ hoạt động của bot | Settings → General (`/space/{workspaceId}/settings/general`). |
| Bot reply delay (smart delay) và Auto-reply cho hội thoại chưa trả lời | Hai nút ở đầu bảng AI Agents (`/space/{workspaceId}/ai-agents`); lưu vào workspace settings. |
| Global Router / AI Router | Tools → Decision profiles (`/space/{workspaceId}/tools/decision-profiles`); kết nối AI Router ở Settings → Integrations → AI Router connections (`/space/{workspaceId}/settings/integrations/decision-connections`). Chỉ super admin. |
| AI hand-over với AI của kênh (Messenger) | Trang chỉnh sửa Page/Messenger (`/space/{workspaceId}/messengers/{id}/edit`), thẻ AI hand-over; "Apply to all customers" nằm trong thẻ này. |
| Master Agent | Settings → Master Agent (`/space/{workspaceId}/settings/master-agent`) và launcher nổi trên các trang workspace. |
| Search Products | Cấu hình cửa hàng (ecommerce) của workspace; xem [docs/ecommerce.md](../../ecommerce.md). |

**Public API, CLI và MCP**

- AI agent và sales profile: `/v1/ai-agents`, `/v1/ai-agents/{id}`, `/v1/ai-agents/{id}/sales-profile` (và `.../propose`, `.../apply`, `.../versions`, `.../revert`), `/v1/ai-agents/{id}/training-messages` (scope `automation`).
- Provider và model defaults: `/v1/ai-providers/defaults`, `/v1/ai-providers/models`, `/v1/ai-providers/health`, `/v1/ai-providers/test-connection`.
- AI pause và draft: `/v1/conversations/{conversationId}/ai-pause`, `/v1/conversations/ai-pause/states`, `/v1/inboxes/{inboxId}/ai-pause`, `/v1/ai-pause/workspace-settings`, `/v1/ai-pause/kill-switch` + `/enable` + `/disable`, `/v1/ai-drafts`, `/v1/ai-drafts/latest`, `/v1/ai-drafts/{draftId}`; bảng operation/scope/CLI đầy đủ ở [docs/ai-pause.md](../../ai-pause.md).
- Workspace settings cho smart delay và auto-reply: `GET/PATCH /v1/workspace/settings` với `smartResponseDelaySeconds`, `autoReplyUnrepliedEnabled`, `autoReplyUnrepliedWindowHours`.
- Keywords: `/v1/keywords`; Global Router: `/v1/decision-profiles` và `/v1/decision-profiles/global-router-destinations`; AI hand-over: `/v1/inboxes/{inboxId}/ai-handover/settings`, `/apply-to-all`, `/apply-to-all/retry`, `/history`.
- Bật/tắt bot hội thoại: `POST /v1/conversations/{id}/enable-bot` và `POST /v1/conversations/{id}/disable-bot`; Handoff re-entry không có endpoint riêng — nó là phản ứng của inbound khi bot đang tắt.
- Master Agent: `/v1/master-agent/messages`, `/sessions`, `/config`, `/pending-actions/...`; xem [docs/master-agent.md](../../master-agent.md).
- CLI và MCP server đọc cùng catalog OpenAPI của public API; tên lệnh/tool sinh theo operation id, một số tool MCP ẩn và được gọi qua `search_tools`/`call_tool`. Các lệnh CLI tiêu biểu cho AI pause nằm trong [docs/ai-pause.md](../../ai-pause.md), cho sales profile trong [docs/ai-agent-sales-profile.md](../../ai-agent-sales-profile.md).

**Giới hạn và điều cần nhớ**

- AI không trả lời tin media-only trần; lượt chỉ có file (ảnh/tài liệu) dùng prompt file-only và chỉ mở reader tương ứng. File không hỗ trợ MIME sẽ không được đọc.
- Smart delay chỉ áp dụng cho lượt không khớp Keyword và chỉ khi có AI agent mặc định hoặc Global Router; nếu không, bot trả lời theo timing mặc định 2 giây.
- `AIDraft` luôn chạy với `tools: {}` — không dùng được knowledge base, sản phẩm, MCP hay handoff; chỉ dựa trên prompt, history và các nguồn đã có trong prompt. Draft không được gửi tự động.
- AI pause dừng cả Global Router vì bản thân đánh giá router là một lệnh gọi model; các đích flow/handoff của router không chạy trong lúc pause.
- Global Router dùng Decision Connection/model riêng, không kế thừa AI Providers; ngược lại agent đích và agent mặc định vẫn dùng cơ chế model của AI agent.
- `handOffIfBotEnabled` mặc định bật lại bot sau 24 giờ (`botResumeAt`); muốn bot tắt hẳn phải tắt thủ công hoặc sau khi nhân viên xử lý xong thì bật lại. AI pause và bot switch là hai hệ độc lập: bật bot không tự gỡ `aiPauseMode`/`aiPausedUntil`, tắt bot không đặt `aiPauseMode`.
- `staffReplyAutoPause` bật mặc định 30 phút; tin nhân viên gửi từ kênh ngoài (echo) chỉ được tính khi `shouldPauseAiForStaffEcho` phân loại là staff thật, không phải echo của bot/AI hoặc tin lịch sử.
- Provider health là passive (dựa trên kết quả gọi thật, không có probe định kỳ); nếu mọi provider bị loại, provider đầu tiên vẫn được thử. Cấu hình provider/defaults kiểm tra connection tồn tại trước khi lưu.
- Auto-reply sweep không có switch theo kênh/agent, không trả lời tin media-only, không backfill quá cửa sổ lookback (tối đa 168 giờ), không gửi thống kê/thông báo; mỗi tin chỉ thử một lần trong TTL marker.
- Handoff re-entry chỉ có tác dụng khi bot đang tắt, agent mặc định tồn tại và có rule `transfer_to_bot`; classifier có thể bỏ sót, khi đó tin vẫn được chuyển tiếp vào nhánh `bot_off` để tạo draft chứ không trả lời.
- AI hand-over với AI của kênh hiện chỉ hỗ trợ Messenger; thread control (WhatsApp/Messenger) có ma trận riêng về trạng thái thread, ngưỡng thời gian và giới hạn của kênh — đọc [docs/whatsapp-conversation-routing.md](../../whatsapp-conversation-routing.md) trước khi vận hành.
- Mọi thay đổi cấu hình trong AI Pause được cache tối đa 5 phút và invalidate khi ghi; conversation state không cache; thay đổi kênh/workspace cần tính đến thời gian cache khi kiểm tra hành vi.
- Khi tài liệu và mã lệch nhau, mã nguồn và test hiện hành thắng; các test liên quan nằm ở `apps/worker/__tests__/` (automated-response, sales-guard, handoff-executor, resume-expired-ai-pauses) và `packages/automated-response/__tests__/`.

## Các luồng AI khác

- **Master Agent (trợ lý điều hành workspace)**: không phải một `AIAgent` trả lời khách; cấu hình ở `MasterAgentConfig`, chạy bằng job `processMasterAgent` trên queue `aiAgent`, thao tác workspace **qua public API** bằng bộ meta-tool `search_tools`, `inspect_tool`, `call_tool`, `get_guide`, với credential nội bộ 5 phút mang quyền của người gọi. Router phân loại `chat`/`off_topic`/`operate`; mọi thao tác ghi đi qua `hitlPolicy` phía server và `MasterAgentPendingAction` khi cần người xác nhận. Xem [docs/master-agent.md](../../master-agent.md).
- **Tự động hoá bình luận và story**: luồng riêng trên queue `integration`/`aiAgent`, không đi qua `processAutomatedResponse` của tin DM. Comment automation có job `processCommentAutomation`, `commentAIReply`, `commentModeration`; story reply/mention có `processStoryReplyAutomation`/`processStoryMentionAutomation`. Các luồng này dùng `generateAIReplyText` (không tools) với agent được gắn trong automation; không có smart delay/debounce của DM, không dùng Global Router, không tạo `AIDraft`. Xem [docs/comment-automation.md](../../comment-automation.md) và bản đồ workflow [workflows/README.md](README.md).

## Nguồn và tài liệu liên quan

**Tài liệu chuyên sâu**

- [docs/ai-pause.md](../../ai-pause.md) — resolver, trạng thái, lịch, kill switch, `AIDraft`, API/CLI.
- [docs/ai-agent-sales-profile.md](../../ai-agent-sales-profile.md) — sales profile, prompt compiler, sales guard 2 tầng, huấn luyện và runbook bật lại bot.
- [docs/ai-providers.md](../../ai-providers.md) — provider, model defaults, động model listing, provider health.
- [docs/auto-reply-unreplied.md](../../auto-reply-unreplied.md) — sweep, gating, query shape, giới hạn.
- [docs/master-agent.md](../../master-agent.md) — kiến trúc Master Agent, catalog, credential, HITL.
- [docs/working-hours.md](../../working-hours.md) — lịch, waiting window, `agent:replied`, Global Router và ca làm việc.
- [docs/whatsapp-conversation-routing.md](../../whatsapp-conversation-routing.md) — thread control, hand-back, resume flow.
- [docs/comment-automation.md](../../comment-automation.md), [docs/ecommerce.md](../../ecommerce.md), [docs/trigger-actions.md](../../trigger-actions.md).
- [../architecture.md](../architecture.md), [workflows/README.md](README.md), [inbound-messages.md](inbound-messages.md), [outbound-campaigns.md](outbound-campaigns.md), [flow-runtime.md](flow-runtime.md), [comment-automation.md](comment-automation.md), [triggers-and-webhooks.md](triggers-and-webhooks.md), [realtime.md](realtime.md).

**Mã nguồn chính**

- Entry và routing: `apps/worker/src/integration/handlers/incoming-message.ts`, `apps/worker/src/integration/routing.ts`, `packages/automated-response/src/enqueue-message.ts`, `enqueue-job.ts`, `process-messages.ts`, `dispatch-reply.ts`, `keyword-match.ts`, `smart-delay.ts`, `constants.ts`.
- Quyết định và sinh câu trả lời: `apps/worker/src/integration/handlers/automated-response/index.ts`, `turn-state.ts`, `ai-pause.ts`, `default-reply.ts`, `product-search.ts`, `global-router.ts`, `replies.ts`, `sales-guard.ts`, `fallback-handoff.ts`, `run-agent-reply.ts`, `rich-reply.ts`.
- Handover và quay lại bot: `apps/worker/src/trigger/services/handoff-executor.service.ts`, `apps/worker/src/integration/handlers/ai-agent-actions/handoff-reentry.ts`, `handoff-reentry-selection.ts`, `action-executor.ts`, `tool-executor.ts`, `apps/worker/src/integration/handlers/handover-response.ts`, `ai-handover-take-back.ts`, `thread-control.ts`.
- Service và package: `packages/business/src/ai-agent/`, `ai-defaults/resolve-models.ts`, `ai-provider-health/`, `ai-pause/`, `decision/`, `ai-handover-settings/`, `auto-reply-unreplied/service.ts`, `conversation/service.ts`, `message/create-outgoing.ts`, `working-hours/agent-reply-metric.ts`, `packages/ai/src/server/`, `packages/decision-config/src/profile.ts`.
- Worker và queue: `apps/worker/src/ai-agent/worker.ts`, `apps/worker/src/ai-agent/handlers/summarize-conversation.ts`, `process-conversation-source.ts`, `process-conversation-source-embedding.ts`, `apps/worker/src/schedule/handlers/sweep-auto-reply-unreplied.ts`, `resume-expired-ai-pauses.ts`, `packages/worker-config/src/queues/ai-agent/index.ts`, `integration/index.ts`, `chat/index.ts`, `schedule/index.ts`.
- Giao diện và API: `apps/builder/src/features/ai-agents/api/public.ts`, `ai-pause/api/public.ts`, `ai-providers/api/public.ts`, `decision-profiles/api/public.ts`, `integration-ai-handover/api/public.ts`, `workspaces/api/public.ts`, `automated-response/api/public.ts`, `apps/builder/src/features/ai-agents/`, `ai-pause/`, `decision-profiles/`, `integration-ai-handover/`, `apps/builder/src/features/ai-agents/components/sales-training/`.
