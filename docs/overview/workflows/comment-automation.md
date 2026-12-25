# Tự động hoá bình luận đa kênh

Trang này mô tả đường đi của một bình luận trên bài đăng hoặc buổi live, từ webhook của kênh tới câu trả lời công khai, tin nhắn riêng, kiểm duyệt và thống kê. Đây là trang gateway: quy tắc chi tiết của từng bước nằm trong [docs/comment-automation.md](../../comment-automation.md) và mã nguồn được dẫn ở cuối trang.

## Tóm tắt

- **Năm kênh, một mô hình chung.** Tài liệu chuyên sâu mang tiêu đề Facebook & Instagram nhưng bao phủ đủ năm `CommentAutomationChannelType`: `messenger` (Facebook Pages), `instagram` (Instagram Login), `instagramFacebook` (Instagram qua Facebook Login), `threads` và `tiktok`. Cả năm dùng chung bảng `CommentAutomation`, một vòng lặp trong worker và một bộ lọc; khác biệt chỉ nằm ở khả năng của kênh (xem mục Khác biệt kênh).
- **Kích hoạt và lưu trữ.** Webhook bình luận đi vào builder, được integration handler tách thành job `incomingComment`; bình luận sửa hoặc xoá đi qua `updateIncomingComment` / `deleteIncomingComment`. `receiveComment` lưu liên hệ, hội thoại gắn bài đăng và tin nhắn bình luận, kiểm tra workspace đang hoạt động, rồi xếp `processCommentAutomation` với `jobId` `comment-auto-{commentId}`.
- **Khớp và trả lời.** `processCommentAutomation` chạy qua các automation đang bật của đúng workspace, kênh và tài khoản, theo thứ tự: lịch → phạm vi bài đăng → hashtag → AI moderation → bộ lọc reply (reply, keyword/mention/exclude, ảnh, liên hệ mới, chống trùng) → like, hide rule và trả lời công khai/tin nhắn riêng. Kiểu reply gồm `text`, `flow`, `AIAgent` hoặc `none`; mỗi kiểu có mặt công khai và riêng.
- **Kiểm duyệt.** AI moderation chạy trước bộ lọc reply và có thể ẩn hoặc xoá; bình luận bị AI kiểm duyệt không bao giờ được trả lời. Hide rule chạy sau bộ lọc reply, chỉ ẩn (có thể hẹn hiện lại) và không chặn reply. Cả hai ghi `CommentModerationLog`.
- **Thống kê và misses.** Mỗi lần dispatch thử ghi `CommentAutomationEvent`; mỗi automation từ chối bình luận ghi `CommentAutomationMiss` kèm lý do. Giao nhận thật được settle từ worker `chat` qua anchor trên message; bộ đếm lifetime nằm trên `CommentAutomation`.
- **Replay và live.** Automation nhắm đúng một bài đăng có thể replay bình luận 7 ngày gần nhất qua job `replayMissedComment` trên queue `low`, có ưu tiên thấp hơn traffic sống. Bình luận trên live được xếp lịch theo nhịp của từng tài khoản và bị giới hạn khả năng theo kênh.
- **Bàn giao.** Sinh nội dung AI là việc của [AI trả lời](ai-replies.md) (job `commentAIReply`); thực thi flow và `commentAnchor` là việc của [Thực thi flow](flow-runtime.md); gửi qua kênh và settle kết quả là việc của [Gửi ra và chiến dịch](outbound-campaigns.md).

Không thuộc phạm vi tài liệu này: Webhook vào do người dùng tự cấu hình (`POST /api/hooks/{token}`, xem [docs/inbound-webhooks.md](../../inbound-webhooks.md)); chi tiết sinh câu trả lời AI, vòng lặp node/step của flow, và cách gửi tin tổng quát của kênh.

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Builder — route webhook | Nhận `GET`/`POST` tại `/integrations/{type}/webhook`, phân giải credential theo tenant và kênh rồi gọi integration handler; không xử lý nặng trong request | `apps/builder/src/app/integrations/[...integration]/route.ts`, `apps/builder/src/app/integrations/[...integration]/webhook.ts` |
| Integration package (5 kênh) | Xác thực chữ ký webhook, parse payload bình luận, chuẩn hoá id, xếp `incomingComment`, `updateIncomingComment`, `deleteIncomingComment`, `tiktokHighIntentComment` | `integrations/messenger/src/handlers/webhook.ts`, `integrations/instagram/src/handlers/webhook.ts`, `integrations/instagram-facebook/src/handlers/webhook.ts`, `integrations/threads/src/handlers/webhook.ts`, `integrations/tiktok/src/handlers/webhook.ts` |
| Builder — cấu hình và bảng | Form tạo/sửa automation cho bốn nhóm kênh, chọn bài đăng, tài khoản, hashtag, lịch; bảng thống kê, View Analytics, moderation log, nút replay bình luận bị lỡ | `apps/builder/src/features/fb-comments/`, `apps/builder/src/features/ig-comments/`, `apps/builder/src/features/threads-comments/`, `apps/builder/src/features/tiktok-comments/`, `apps/builder/src/features/shared/comment-automation/` |
| Worker `integration` | Tiêu thụ job bình luận: `incomingComment`, `processCommentAutomation`, `deferredCommentPrivateReply`, `tiktokHighIntentComment`; chuyển tiếp job `commentAIReply` cũ sang queue AI | `apps/worker/src/integration/worker.ts` |
| `receiveComment` | Bỏ qua bình luận tự viết, tìm/tạo liên hệ và hội thoại, lưu message, attachment, avatar, cờ live; xếp hoặc chạy inline automation | `apps/worker/src/integration/handlers/received-message.ts` |
| `processCommentAutomation` và các helper | Vòng lặp automation, bộ lọc, chống trùng, like, hide rule, kiểm duyệt AI, reply công khai/riêng, ghi event/miss, ưu tiên replay | `apps/worker/src/integration/handlers/comment-automation/` |
| Worker `chat` | Gửi reply công khai và DM, bước gửi của flow, like, ẩn/xoá/hiện lại bình luận; settle event và moderation log | `apps/worker/src/chat/worker.ts`, `apps/worker/src/lib/comment-moderation.ts`, `apps/worker/src/lib/comment-automation-anchor.ts` |
| Worker `aiAgent` | Tiêu thụ `commentModeration` và `commentAIReply` | `apps/worker/src/ai-agent/worker.ts` |
| Worker `low` | Tiêu thụ `replayMissedComment`, gọi lại `receiveComment` với cờ replay và đếm lùi trạng thái xử lý | `apps/worker/src/low/worker.ts` |
| Business | Truy vấn automation active theo tài khoản, kiểm tra lịch và phạm vi tài khoản, dedup, lock/counter/nhịp cho replay và live | `packages/business/src/comment-automation/service.ts`, `packages/business/src/comment-automation/account-scope.ts`, `packages/business/src/comment-automation/post-target.ts` |
| Analytics | Ghi event, miss, moderation log; cập nhật bộ đếm; xử lý seen/clicked và các truy vấn thống kê | `packages/analytics/src/services/comment-automation-analytics.service.ts` |
| Database | Schema và partials: kiểu dữ liệu, khả năng kênh, lý do miss, hide rule, trạng thái event | `packages/database/src/schema/comment-automation*.ts`, `packages/database/src/partials/comment-automation*.ts` |
| Queue config | Định nghĩa job type, priority replay, retention và kết nối queue | `packages/worker-config/src/queues/integration/index.ts`, `packages/worker-config/src/queues/ai-agent/index.ts`, `packages/worker-config/src/queues/low/index.ts` |
| Public API / CLI / MCP | CRUD automation, thống kê, moderation log và `processMissedComments` (scope `automation`, `analytics`) | `apps/builder/src/features/fb-comments/api/public.ts`, `apps/builder/src/features/ig-comments/api/public.ts`, `apps/builder/src/features/threads-comments/api/public.ts`, `apps/builder/src/features/tiktok-comments/api/public.ts`, `apps/builder/src/features/shared/comment-automation/api/public.ts`, `apps/builder/src/features/analytics/api/public-comment-automation.ts` |

## Luồng chính

```mermaid
sequenceDiagram
  autonumber
  participant P as Kênh (Meta, TikTok)
  participant B as Builder webhook
  participant H as Integration handler
  participant Q as BullMQ integration
  participant W as Worker integration
  participant DB as PostgreSQL
  participant A as Worker chat / aiAgent
  participant C as API kênh

  P->>B: POST /integrations/{type}/webhook
  B->>H: Xác thực chữ ký, chọn handler theo kênh
  H->>H: Tách sự kiện bình luận, chuẩn hoá id và parent
  H->>Q: add incomingComment hoặc updateIncomingComment, deleteIncomingComment
  H-->>P: 200 OK
  Q->>W: Job incomingComment
  W->>W: receiveComment bỏ qua bình luận tự viết, enrich TikTok
  W->>DB: Tìm hoặc tạo Contact, ContactInbox, Conversation gắn postId
  W->>DB: Lưu Message loại comment, attachment, avatar, cờ live
  W->>W: Kiểm tra workspace đang hoạt động (isActiveNow)
  W->>Q: add processCommentAutomation jobId comment-auto-{commentId}
  Q->>W: Job processCommentAutomation
  W->>DB: findActiveAutomations theo workspace, kênh, inboxId
  loop Từng automation active
    W->>W: Bộ lọc lịch, bài đăng, hashtag, AI moderation, reply, keyword, ảnh, dedup
    W->>DB: claimDedup nếu bật replyOncePerUserPerPost
    W->>A: enqueue like và hide rule (chat)
    W->>DB: Ghi CommentAutomationEvent cho nhánh đã dispatch
    W->>A: enqueue sendChannelMessage, sendFlow hoặc commentAIReply
    W->>DB: Ghi CommentAutomationReply (hoặc hoàn lại nếu không gửi được gì)
    A->>C: Gửi bình luận, DM, like, ẩn hoặc xoá
    C-->>A: Kết quả API
    A->>DB: Settle event delivered hoặc failed, và settle moderation log
  end
  W->>DB: Ghi một lô CommentAutomationMiss cho các automation bỏ qua
```

1. **Webhook vào builder và integration handler.** Kênh gọi `/integrations/{type}/webhook`. Route chung của builder phân giải credential và chọn integration handler; handler xác thực chữ ký theo kênh, parse, chuẩn hoá rồi xếp job, không gọi API kênh trong request. Chi tiết xác thực và đường vào chung nằm ở [Tiếp nhận tin nhắn](inbound-messages.md). Các nhánh bình luận theo kênh:

   | Kênh (`type`) | Sự kiện webhook | Job xếp vào `integration` | Ghi chú |
   | --- | --- | --- | --- |
   | Messenger (`messenger`) | `feed` với `verb: add` / `edited` / `remove` | `incomingComment` / `updateIncomingComment` / `deleteIncomingComment` | Bỏ qua bình luận do chính Page viết (`from.id === entry.id`). `feed` không có tín hiệu live; live được suy ra ở worker. |
   | Instagram Login (`instagram`) | `comments`, `live_comments` | `incomingComment` | Chỉ gửi bình luận mới, không có sự kiện sửa/xoá. Field `live_comments` đặt `isLive`. |
   | Instagram qua Facebook (`instagramFacebook`) | `comments`, `live_comments` | `incomingComment` | Handler riêng của package `instagram-facebook`, cùng shape payload; `integrationType` ghi `instagramFacebook`. |
   | Threads (`threads`) | topic `moderate`, field `replies` | `incomingComment` | Bỏ qua reply do chủ bài viết viết; bỏ qua payload không phải topic `moderate`. `postId` là `root_post.id`, `parentId` là `replied_to.id`, `fromId` là username viết thường. |
   | TikTok (`tiktok`) | `comment.update` (`comment_action: insert` / `delete`); `im_receive_high_intent_comment` | `incomingComment` / `deleteIncomingComment`; `tiktokHighIntentComment` | Thay đổi hiển thị (`set_to_hidden`, `set_to_friends_only`, `set_to_public`) bị bỏ qua. `parent_comment_id = 0` được chuẩn hoá thành không có parent. Bình luận thiếu `unique_identifier` bị bỏ. |

2. **`receiveComment` lưu bình luận.** Worker `integration` gọi `receiveComment`; hàm bỏ qua bình luận do chính chủ viết, tìm inbox và integration theo identifier, tạo hoặc cập nhật liên hệ, hội thoại gắn bài đăng (`Conversation.sourceId = postId`), lưu `Message` loại `comment` cùng attachment/avatar, gắn cờ live và ghi quan hệ `ContactInboxPost` nếu kênh hỗ trợ. Với TikTok, danh tính người viết được lấy thêm từ API trước khi tạo liên hệ; không xác định được thì bình luận vẫn được lưu nhưng automation bị giữ lại để tránh tài khoản tự trả lời chính mình. Hàm kiểm tra workspace đang hoạt động (`isActiveNow`: cờ `isActive` và khung giờ workspace nếu có) rồi mới xếp automation. Bình luận đã tồn tại từ lần chạy trước vẫn được xếp lại: việc enqueue là idempotent theo `jobId` `comment-auto-{commentId}`, và job automation hoàn tất được giữ 24 giờ; Threads/TikTok đặt `attempts: 1` cho job automation. Bình luận live có thêm độ trễ theo nhịp tài khoản.

3. **`processCommentAutomation` nạp ngữ cảnh và chọn automation.** Job đọc integration, `contactInbox`, workspace và danh sách `CommentAutomation` đang bật khớp `workspaceId` + `type` (kênh) + `inboxId` (automation gắn một tài khoản, hoặc `NULL` nghĩa là mọi tài khoản của kênh). Trước vòng lặp, tag tracking có thể chạy một lần cho cả bình luận. Nếu job đến từ replay bình luận bị lỡ thì danh sách được lọc còn đúng `onlyAutomationId`; mỗi automation được áp giới hạn khả năng live trước khi vào vòng lặp. Mọi nhánh bỏ qua trong bộ lọc reply đều ghi log `Comment automation skipped` kèm lý do và gom thành một bản ghi miss; riêng lúc chờ AI moderation thì chưa ghi miss.

4. **Bộ lọc, chống trùng và trả lời.** Mỗi automation đi lần lượt qua lịch, phạm vi bài đăng, hashtag, AI moderation và các bộ lọc reply; sơ đồ dưới là thứ tự thực tế. Sau khi qua hết bộ lọc, automation like bình luận nếu bật và kênh hỗ trợ, chạy hide rule (không chặn reply), rồi gửi `publicReply` và `privateReply`. Bản ghi dedup `(automationId, contactId, postId)` được giữ khi đã dispatch ít nhất một nhánh hoặc khi automation không cấu hình reply nào; nếu đã claim trước mà không gửi được gì thì được hoàn lại. `repliesCount` tăng một lần cho mỗi bình luận đã trả lời (kể cả khi cả nhánh công khai và nhánh riêng cùng đi), theo quy ước của kênh: kênh có DM thì đếm nhánh riêng, Threads thì đếm nhánh công khai.

5. **Kiểm duyệt.** AI moderation chạy trước bộ lọc reply, còn hide rule chạy sau khi bình luận đã qua bộ lọc; cả hai ghi `CommentModerationLog` và đều không phải là một lần trả lời. Bình luận bị AI kiểm duyệt không bao giờ được trả lời; hide rule thì ẩn và vẫn trả lời theo mẫu "DM khách rồi ẩn bình luận". Chi tiết ở mục Kiểm duyệt bên dưới.

6. **Thống kê, misses và replay.** Mỗi lần dispatch thử mở một `CommentAutomationEvent` theo `(automationId, commentId, replyChannel)` với trạng thái `sent`; kết quả gửi thật được settle bằng `deliveredAt` hoặc chuyển `failed` từ worker `chat`/`aiAgent` qua anchor trên message hoặc qua outcome của job. Mỗi automation từ chối bình luận ghi một `CommentAutomationMiss` kèm lý do; các miss được ghi thành một lô sau vòng lặp. Bình luận có trước khi automation tồn tại hoặc có webhook bị mất được replay qua "Process missed comments" (mục Replay bình luận bị lỡ).

### Bộ lọc và khớp automation

```mermaid
flowchart TD
  START["Bình luận vào processCommentAutomation"] --> CTX["Nạp integration, contactInbox, workspace và automation active theo workspace, kênh, inboxId"]
  CTX --> SCHED{"Trong lịch hoạt động?"}
  SCHED -->|"Không"| M1["Miss outsideSchedule"]
  SCHED -->|"Có"| POST{"matchPost khớp bài đăng?"}
  POST -->|"Không"| M2["Miss postNotMatched"]
  POST -->|"Có"| TAG{"Automation nhắm hashtags?"}
  TAG -->|"Caption không đọc được"| M3["Miss postCaptionUnavailable"]
  TAG -->|"Caption không chứa hashtag đích"| M4["Miss postHashtagNotMatched"]
  TAG -->|"Khớp hoặc không dùng hashtags"| AIMOD{"AI moderation đang bật?"}
  AIMOD -->|"Có"| AIJOB["Chờ job commentModeration; automation này chưa ghi miss"]
  AIMOD -->|"Không"| REP{"ignoreCommentReplies và là reply?"}
  REP -->|"Có"| M5["Miss commentIsReply"]
  REP -->|"Không"| KW{"Keyword, mention, exclude khớp?"}
  KW -->|"Không"| M6["Miss keywordsNotMatched hoặc mentionCountNotMatched"]
  KW -->|"Có"| IMG{"onlyCommentsWithImage?"}
  IMG -->|"Không có ảnh"| M7["Miss noImageAttachment"]
  IMG -->|"Có ảnh, không bật, hoặc kênh không hỗ trợ"| NEW{"replyToNewContactsOnly?"}
  NEW -->|"Liên hệ đã có inbox khác"| M8["Miss contactNotNew"]
  NEW -->|"Liên hệ mới hoặc không bật"| DEDREAD{"Đã có dedup cho user và bài này?"}
  DEDREAD -->|"Có"| M9["Miss alreadyRepliedOnPost"]
  DEDREAD -->|"Không"| OTHER{"Tắt replyToUsersWhoCommentedOnOtherPosts?"}
  OTHER -->|"Đã tương tác bài khác"| M10["Miss engagedOnOtherPost"]
  OTHER -->|"Chưa hoặc không bật"| CLAIM{"Cần claimDedup?"}
  CLAIM -->|"Thua claim đồng thời"| M11["Miss alreadyRepliedOnPost"]
  CLAIM -->|"Thắng hoặc không bật"| SIDE["Like nếu bật; chạy hide rule"]
  SIDE --> PUB["executePublicReply: none, text, flow hoặc AIAgent"]
  PUB --> PRIV["executePrivateReply: kiểm tra cờ, cửa sổ, quota, high intent"]
  PRIV --> DEDUP["Ghi dedup nếu đã dispatch hoặc không cấu hình reply; hoàn lại nếu không gửi được gì"]
  DEDUP --> COUNT["Tăng repliesCount theo quy ước kênh"]
  M1 & M2 & M3 & M4 & M5 & M6 & M7 & M8 & M9 & M10 & M11 --> MISS["Ghi một lô CommentAutomationMiss sau vòng lặp"]
```

Thứ tự và ý nghĩa của từng chặn:

- **Lịch:** `startTime`/`endTime` so theo `HH:mm` trong timezone workspace; hỗ trợ khung qua đêm; thiếu một trong hai mốc thì luôn trong lịch.
- **Phạm vi bài đăng:** `all` chỉ khớp bình luận không phải live; `live` chỉ khớp bình luận live; `postIds` khớp cả hai theo phần id cuối sau khi chuẩn hoá (`normalizePostId`); `hashtags` khớp như `all` rồi được xét thêm caption. Vì `all` và `live` tách nhau, một bình luận live không bị cả hai loại automation cùng trả lời; riêng `postIds` là ngoại lệ.
- **Hashtag:** caption được đọc theo thứ tự cache Redis 10 phút → API kênh (timeout 10 giây) → caption đã lưu trên `ChannelPost` với Facebook/Instagram. Không đọc được caption được tính là không khớp (`postCaptionUnavailable`) chứ không đoán. TikTok cần scope `video.list` để đọc caption.
- **AI moderation:** đứng trước mọi bộ lọc reply để bình luận độc hại được kiểm tra dù automation có trả lời hay không; khi bật, automation tạm nhường và chưa ghi miss (xem mục Kiểm duyệt).
- **Reply:** chỉ bỏ qua khi `ignoreCommentReplies` bật và `isCommentReply` xác định là reply to bình luận khác. Hàm này so id cuối của `parentId` với `postId`/`commentId`, không so chuỗi thô, vì `parent_id` của bình luận gốc trên Facebook thay đổi theo loại bài đăng.
- **Keyword và mention:** so khớp sau khi chuẩn hoá chữ thường và bỏ dấu; `equal` so cả bình luận, `contain` so chuỗi con; `excludeKeywords` loại trừ sau cùng. Kiểu `mentions` bỏ qua keyword và yêu cầu bình luận gắn ít nhất `mentionCount` tài khoản (1–5). Facebook dùng `message_tags` thật; các kênh còn lại parse `@handle` từ text và đối chiếu username liên hệ.
- **Ảnh:** `onlyCommentsWithImage` chỉ được thực thi trên Messenger và Threads; kênh không hỗ trợ thì worker chỉ ghi log `image filter unsupported` và bỏ qua điều kiện, không bỏ qua cả bình luận.
- **Liên hệ mới:** `replyToNewContactsOnly` bỏ qua khi liên hệ có nhiều hơn một `ContactInbox` (tức đã từng tương tác qua inbox khác).
- **Chống trùng:** đọc dedup trước để giữ đúng lý do miss, sau đó `claimDedup` mới là chốt chặn thật: `INSERT ... ON CONFLICT DO NOTHING RETURNING` trên unique index `(automationId, contactId, postId)`. Hai bình luận của cùng một người gửi cách nhau vài mili giây thì chỉ một lần claim thắng. `replyToUsersWhoCommentedOnOtherPosts` (mặc định bật) khi tắt sẽ chặn người đã được trả lời trên bài khác của cùng automation.

Mỗi nhánh bỏ qua tương ứng một giá trị `reason` trong `CommentAutomationMiss`; bảng đầy đủ nằm ở [Dữ liệu và trạng thái](#dữ-liệu-và-trạng-thái).

### Kiểm duyệt

```mermaid
flowchart TD
  GATE["Automation đã qua lịch, bài đăng, hashtag"] --> AIEN{"AI moderation bật?"}
  AIEN -->|"Không hoặc moderationChecked"| FILTERS["Đi qua bộ lọc reply (sơ đồ trên)"]
  AIEN -->|"Có"| ENQ["Enqueue aiAgent.commentModeration; bỏ qua automation này ở lượt hiện tại"]
  ENQ --> RE{"Automation còn active, agent còn, comment không rỗng?"}
  RE -->|"Không"| RESUME["Enqueue processCommentAutomation onlyAutomationId + moderationChecked"]
  RE -->|"Có"| CLASS["Phân loại bằng model Classify của workspace, fallback model của agent; cache verdict 10 phút"]
  CLASS --> PROV{"Có provider lỗi hết?"}
  PROV -->|"Có (fail open)"| RESUME
  PROV -->|"Không"| CAT{"Thuộc category đã chọn?"}
  CAT -->|"Không"| RESUME
  CAT -->|"Có"| AILOG["Ghi miss moderated và CommentModerationLog source ai, pending"]
  AILOG --> AIACT["Enqueue chat ẩn hoặc xoá, jobId moderate-comment-automationId-commentId"]
  AIACT --> SETTLE["Chat worker gọi kênh và settle log done hoặc failed"]
  RESUME --> FILTERS
  FILTERS --> SIDE["Like nếu bật; applyHideRules"]
  SIDE --> HRULE{"Hide rule khớp?"}
  HRULE -->|"Có"| HLOG["Ghi CommentModerationLog source rule, action hide, pending"]
  HLOG --> HACT["Enqueue chat ẩn; nếu showCommentsAfter thì enqueue hiện lại trễ"]
  HRULE -->|"Không"| REPLY["Gửi public/private reply"]
  HACT --> REPLY
  HACT --> SETTLE
```

**AI moderation** (`hideComments.aiModeration`) gồm `enabled`, agent, `categories` (`hate`, `offensive`, `harassment`, `negative`, `spam`), `instruction` và `action` (`hide`/`delete`). Automation phải hỗ trợ ẩn bình luận và bình luận phải ẩn được trên kênh (Threads chỉ ẩn được bình luận gốc); Threads bị ghim action `hide`, Instagram Live bị ghim tắt. Worker xếp job `commentModeration` lên queue `aiAgent` với `jobId` `comment-moderation-{automationId}-{commentId}` (bản replay có thêm hậu tố `-replay-{id}`), rồi bỏ qua automation đó ở lượt hiện tại; chưa có miss nào được ghi.

`processCommentModeration` đọc lại automation và agent; nếu một trong hai không còn hoạt động hoặc comment rỗng thì resume reply. Việc phân loại dùng model Classify mặc định của workspace, fallback về danh sách model của agent được chọn (prompt của agent không được dùng), với hướng dẫn cố định và nội dung bình luận đặt trong user message như dữ liệu không tin cậy. Các provider được thử lần lượt; verdict được cache 10 phút theo workspace, comment, agent, category và instruction. Nếu mọi provider lỗi, worker fail open và resume reply. Nếu bình luận thuộc category đã chọn, worker ghi miss `moderated`, ghi `CommentModerationLog` (`source: ai`, category, lý do, provider, model), rồi xếp job ẩn hoặc xoá trên queue `chat`; bình luận đó không được trả lời. Nếu không bị gắn cờ, worker xếp lại `processCommentAutomation` cho đúng automation với `onlyAutomationId` và `moderationChecked: true` để đi tiếp mà không kiểm tra AI lần nữa.

**Hide rule** (`hideComments.*`) chỉ chạy cho bình luận đã qua mọi bộ lọc reply và có message row trong inbox; không có message row thì worker cảnh báo và bỏ qua like/hide/parent threading nhưng vẫn gửi reply. `matchHideRule` trả về rule đầu tiên khớp theo thứ tự: `all`, `hasPhoneNumber`, `hasLink`, `hasKeywords`, `hasImage`, `hasVideo`, `hasGif`, `hasEmoji`; các khóa mới thêm mà row cũ thiếu được đọc là tắt. Khi khớp, worker ghi `CommentModerationLog` (`source: rule`, rule, keyword nếu có), xếp job ẩn với `jobId` cố định `moderate-comment-{automationId}-{commentId}`, và nếu `showCommentsAfter` khác `none` thì xếp thêm job hiện lại trễ `unhide-comment-{commentId}`. Hide rule không bao giờ chặn reply và lỗi ẩn không bị ghi thành lỗi reply. AI moderation không bị hẹn hiện lại; bình luận đã bị AI xoá thì không thể khôi phục.

Cả hai đường đều settle `CommentModerationLog` trong worker `chat` qua `settleCommentModeration`: `done` khi kênh chấp nhận, `failed` kèm lỗi khi gọi kênh thất bại và job được ném lại để BullMQ retry. AI moderation xoá được trên Messenger, cả hai biến thể Instagram và TikTok; Threads không có endpoint xoá. Xem `commentAutomationChannelSupportsDelete`.

### Kiểu reply và comment anchor

`publicReply` và `privateReply` đều có dạng `{ type, value }` với `type` là `none`, `text`, `flow` hoặc `AIAgent`; `none` nghĩa là không gửi. Hai nhánh được xử lý độc lập và có thể cùng gửi trong một automation.

- **`text` công khai:** `value`/`values` chứa tối đa `COMMENT_REPLY_MAX_TEXTS` (10) tin. Mỗi tin là một comment reply riêng, đặt cách nhau 3 giây, và cả bộ tính là một reply/event. `value` giữ tin đầu tiên để tương thích; đọc và ghi qua `resolveReplyTexts`/`normalizeReplyTexts`.
- **`flow` công khai:** xếp `sendFlow` trên hội thoại gắn bài đăng với `commentAnchor.replyChannel = "public"`. Anchor công khai không bị tiêu hao nên mọi bước gửi tin của flow đều đăng dưới bình luận, kể cả sub-flow; `metadata` mang `commentAutomationId` để quy click về automation. Anchor không đi qua bước Wait: sau Wait, các bước tiếp theo quay về gửi DM thường.
- **`text` riêng:** gửi đồng bộ qua Send API neo theo `comment_id` của kênh. Meta và TikTok chỉ nhận một DM neo cho mỗi bình luận, nên nhánh riêng luôn là một tin.
- **`flow` riêng:** xếp `sendFlow` trên hội thoại DM, không phải hội thoại gắn bài đăng, với `commentAnchor.replyChannel = "private"`. Anchor riêng là một lần: bước tạo tin đầu tiên dùng Send API neo theo bình luận, sau đó anchor được đánh dấu đã dùng; các tin sau đi đường DM thường và cần contact còn trong cửa sổ 24 giờ (ngoài cửa sổ lỗi `comment_private_reply_already_used`). TikTok không hỗ trợ flow ở nhánh riêng.
- **`AIAgent`:** cả nhánh công khai và riêng đều xếp job `commentAIReply` (delay theo `replyAfter`) để sinh text bằng agent được chọn rồi gửi theo đúng nhánh: bình luận công khai nhận comment reply, nhánh riêng nhận DM. Worker không dùng pipeline automated-response của DM; xem [AI trả lời](ai-replies.md).

Chi tiết cơ chế anchor, trạng thái `spent` và các bước tạo tin nằm ở [Thực thi flow](flow-runtime.md).

## Nhánh, lỗi và idempotency

### Replay bình luận bị lỡ

```mermaid
flowchart TD
  ACT["Người dùng chạy Process missed comments"] --> TGT{"resolveMissedCommentsTarget: automation active, đúng một postId, trong lịch?"}
  TGT -->|"Không"| ERR["Từ chối: notSinglePost, inactive hoặc outsideSchedule"]
  TGT -->|"Có"| WS{"Workspace đang hoạt động?"}
  WS -->|"Không"| ERR2["Từ chối: workspaceInactive"]
  WS -->|"Có"| LOCK{"claimMissedCommentsRun: Redis lock 30 phút và counter?"}
  LOCK -->|"Đang chạy"| ERR3["Từ chối: alreadyRunning"]
  LOCK -->|"Được"| SCAN["Quét bình luận 7 ngày gần nhất, mọi trang, theo kênh và tài khoản"]
  SCAN --> HANDLED["findProcessedCommentIds: bỏ comment đã có Event hoặc Miss"]
  HANDLED --> CNT["startMissedCommentsReplay đếm số replay"]
  CNT --> PACE["reserveMissedCommentsReplayWindow theo tài khoản, cách 1 giây mỗi comment"]
  PACE --> ENQ["addBulk low.replayMissedComment, jobId missed-comment-automationId-commentId, attempts 1"]
  ENQ --> LOW["low worker gọi receiveComment kèm replay"]
  LOW --> INGEST["Lưu message với createdAt gốc; processCommentAutomation inline onlyAutomationId"]
  INGEST --> PRIO["runAsMissedCommentReplay: enqueue trong handler comment đi kèm priority 10"]
  PRIO --> SETTLE["finishMissedCommentReplay đếm lùi khi replay xong"]
  SETTLE --> DONE["Counter về 0 thì xoá trạng thái processing"]
```

- **Khi nào dùng được:** chỉ automation đang bật, nhắm đúng một bài đăng cụ thể (`post: { type: "postIds", value: [id] }`) và đang trong lịch hoạt động. Ngoài lịch thì bị từ chối ngay từ đầu, vì mỗi bình luận replay sẽ bị ghi miss `outsideSchedule` và miss đó đánh dấu bình luận đã được xử lý vĩnh viễn. Workspace cũng phải đang hoạt động, nếu không worker sẽ bỏ qua bình luận mà không báo gì.
- **Quét và chọn:** `processMissedComments` quét mọi trang bình luận trong 7 ngày gần nhất (có giới hạn an toàn số trang), chuẩn hoá từng bình luận giống hệt webhook của kênh, loại các comment đã có `CommentAutomationEvent` hoặc `CommentAutomationMiss` cho đúng automation này, rồi xếp phần còn lại theo thứ tự cũ trước. Comment đã được automation khác xử lý vẫn được replay cho automation này.
- **Nhịp và ưu tiên:** mỗi bình luận là một job `replayMissedComment` trên queue `low`; thời gian chờ được đặt trước theo tài khoản (`reserveMissedCommentsReplayWindow`), mỗi comment cách 1 giây, nên nhiều lần chạy trên cùng một Page xếp hàng sau nhau thay vì cùng lúc. Job có `priority` 10 và `attempts: 1`; nếu bình luận lỗi trước khi kịp ghi event/miss thì không retry mà lần chạy sau sẽ nhặt lại.
- **Trong worker:** `receiveComment` lưu message với `createdAt` gốc của bình luận để trùng khớp row cũ, rồi chạy `processCommentAutomation` inline với `onlyAutomationId` thay vì xếp lên queue `integration`. Toàn bộ thân hàm chạy trong `AsyncLocalStorage` của `runAsMissedCommentReplay`; mọi enqueue trong handler comment đi qua `withReplayPriority` nên nhận priority 10, nhường trước traffic sống trên các queue dùng chung. Ngân sách DM của bình luận được khởi tạo từ `hasSentPrivateReply` để không gửi DM lần hai nếu automation khác đã dùng.
- **Trạng thái xử lý:** Redis giữ khóa chạy 30 phút và bộ đếm số replay còn lại; bộ đếm được đặt trước khi enqueue, trừ các job enqueue lỗi và kéo dài TTL qua thời điểm replay cuối. `low` worker gọi `finishMissedCommentReplay` trong `finally`, nên replay gửi, bỏ qua hay lỗi đều được đếm lùi; hết counter thì xóa trạng thái. Giao diện hiển thị "Processing missed comments" và hỏi trạng thái mỗi 5 giây khi một lần chạy đang diễn ra.

### Sửa, xoá và sự kiện phụ

- **Messenger:** `feed` với `verb: edited` xếp `updateIncomingComment` để cập nhật text của message theo `sourceId` và phát realtime; `verb: remove` xếp `deleteIncomingComment` để soft-delete bình luận trong inbox. Hai sự kiện này không chạy lại automation.
- **TikTok:** `comment_action: delete` xếp `deleteIncomingComment`; các thay đổi hiển thị bị bỏ qua có log. `im_receive_high_intent_comment` đi đường riêng: `tiktokHighIntentComment` ghi cờ `tiktokHighIntent` lên message của bình luận đã lưu, thử tối đa 6 lần với backoff 30 giây (khoảng 16 phút) nếu bình luận chưa về, để bù cho việc hai webhook của TikTok không có thứ tự.
- **Instagram (cả hai biến thể):** chỉ có webhook bình luận mới, không có sửa/xoá. **Threads:** chỉ có reply mới.
- **Bình luận trùng webhook:** bình luận đã được lưu vẫn đi tiếp tới bước xếp automation; `jobId` `comment-auto-{commentId}` cùng thời hạn 24 giờ chặn việc chạy lại, còn `CommentAutomationEvent`, `CommentAutomationMiss`, `CommentModerationLog` đều unique theo khóa tự nhiên nên retry không nhân đôi bản ghi.

### Retry, giới hạn và idempotency

| Cơ chế | Hành vi |
| --- | --- |
| Job `incomingComment` / `processCommentAutomation` | Mặc định của queue `integration` là 2 lần thử, backoff exponential 5 giây; Threads và TikTok đặt `attempts: 1` cho `processCommentAutomation` vì reply của hai kênh này không idempotent (gọi lại sẽ đăng bình luận thứ hai). Job `processCommentAutomation` được giữ 24 giờ để `jobId` còn chặn webhook gửi lại trong lúc bùng nổ comment. |
| Reply công khai / DM nhiều bước | Reply công khai của Threads và TikTok cũng chỉ một lần thử. Reply nhiều tin công khai của `text` được đặt cách nhau 3 giây để các worker song song không đảo thứ tự; cả bộ là **một** reply, một event, một lần tăng `repliesCount`. Nếu tin đầu đã đi mà tin sau lỗi, event vẫn là `delivered`; chỉ khi tất cả cùng lỗi mới thành `failed`. |
| Flow công khai | `sendFlowStep` nuốt lỗi để flow đi tiếp; vì vậy một flow nhiều bước có thể settle event nhiều lần. Chỉ cần một bước gửi được là event `delivered`; nếu mọi bước lỗi thì `failed`. Bước lỗi vẫn hiện `sendError` trên message trong inbox. |
| Flow riêng | Chạy trên hội thoại DM, gửi message đầu qua Send API neo theo `comment_id`; các message sau chỉ gửi được trong cửa sổ 24 giờ, ngoài cửa sổ sẽ lỗi `comment_private_reply_already_used` và được ghi `sendError`. Chạy flow riêng trên hội thoại gắn bài đăng sẽ làm flow kẹt ở bước chờ mà không báo lỗi. |
| AI reply | Event được mở với `replyText` rỗng trước khi xếp job `commentAIReply`; `processCommentAIReply` settle cùng row bằng text sinh ra hoặc đánh dấu `failed` kèm lý do bỏ qua. Mọi lần hoàn dedup đều đi kèm settle để không có bình luận không được trả lời nào hiện thành công trên thống kê. |
| DM bị chặn trước khi gửi | Thiếu khả năng DM (Threads), cửa sổ private reply đã hết, ngân sách DM của bình luận đã bị automation khác dùng, hoặc quota tin bot của owner đã chạm trần: worker không gọi kênh mà ghi event `failed` kèm `errorDetail` dễ đọc. Đây là một lần **thử**, không phải miss. |
| DM TikTok có điều kiện | Khi bình luận chưa được TikTok gắn cờ high intent, worker giữ ngân sách DM và xếp `deferredCommentPrivateReply`; job tự xếp lại sau 45 giây, 3 phút, 10 phút; vẫn chưa có cờ thì ghi một event `failed` giải thích lý do. Ngân sách DM được tính ngay từ lúc hoãn để automation thứ hai không xếp thêm một deferral nữa; khi DM gửi được, handler deferred tự tăng `repliesCount`. |
| Dedup ledger | `claimDedup` thắng mới được trả lời; row được giữ khi đã dispatch hoặc khi automation không cấu hình reply nào, và được xoá khi job async (flow/AI) bỏ cuộc mà không gửi gì. Riêng flow không hoàn row khi lỗi giữa chừng, vì flow có thể lỗi rất lâu sau khi đã gửi. |
| Lỗi trong một automation | Vòng lặp bắt lỗi theo từng automation để automation kế tiếp vẫn chạy; các nhánh reply đã cấu hình nhưng chưa kịp dispatch được ghi event `failed`. Nếu chưa có nhánh nào dispatch và đã claim dedup thì row được hoàn lại. |
| Giới hạn kênh | Năng lực không có trên kênh được ghi log `Comment automation capability unsupported` và không tạo event thất bại, vì không có lời gọi API kênh nào thất bại: ví dụ Threads không có DM hay like, điều kiện `onlyCommentsWithImage` trên Instagram/TikTok. Riêng like trên Instagram Login vẫn đi tới handler và được bỏ qua tại đó (có log, không gọi API). |

## Dữ liệu và trạng thái

| Bảng | Khóa / trường chính | Vai trò |
| --- | --- | --- |
| `CommentAutomation` | Cấu hình: `type`, `inboxId`, `post`, `startTime`/`endTime`, `options`, `hideComments`, `publicReply`, `privateReply`, `replyAfter`, `isActive`; bộ đếm: `repliesCount`, `sentCount`, `deliveredCount`, `seenCount`, `clickedCount`, `failedCount`, `missedCount`, `moderatedCount` | Một automation cho một cấu hình; `inboxId` `NULL` là mọi tài khoản của kênh. `type` được ghi lúc tạo và không đổi. |
| `CommentAutomationReply` | Unique `(automationId, contactId, postId)` (`CommentAutomationReply_dedup_idx`) | Sổ dedup "một lần trả lời mỗi người mỗi bài"; không chứa text hay kết quả gửi. |
| `CommentAutomationEvent` | Unique `(automationId, commentId, replyChannel)`; `replyType`, `replyText`, `status` (`sent`/`failed`), `errorDetail`, các mốc `deliveredAt`/`seenAt`/`clickedAt`, `occurredAt` | Nguồn duy nhất cho View Analytics và Error Logs của automation. Một bình luận có thể có tối đa hai row: một công khai, một riêng. Row `sent` được giữ suốt đời automation; chỉ row `failed` bị dọn sau 30 ngày. |
| `CommentAutomationMiss` | Unique `(automationId, commentId)`; `reason`, `commentText`, `occurredAt` | Ghi mỗi lần automation được thấy bình luận rồi từ chối; không bao giờ bị dọn. Một bình luận có thể sinh tối đa `N-1` miss cho `N` automation active cùng tài khoản. |
| `CommentModerationLog` | Unique `(automationId, commentId)`; `source` (`rule`/`ai`), `rule`, `matchedKeyword`, `categories`, `reason`, `action` (`hide`/`delete`), `status` (`pending`/`done`/`failed`), `errorDetail` | Ghi mỗi bình luận bị ẩn/xoá và lý do; giữ `commentText` kể cả sau khi bình luận đã bị xoá; không bị dọn. |
| `Message`, `Conversation` | `Message.type = "comment"`, `parentId`, `contentAttributes.postId`, `isLiveComment`, `tiktokHighIntent`, `totalTagged`/`totalNewTagged`; reply có `contentAttributes.replyToCommentId` và `commentAutomation: { automationId, replyChannel }` | Hội thoại bình luận neo vào bài đăng (`sourceId = postId`); reply công khai nằm trên hội thoại đó, còn luồng riêng chạy trên hội thoại DM. Anchor `commentAutomation` là thứ chat worker đọc để settle event. |

**Trạng thái event gửi.** Event được mở với `status: "sent"` khi dispatch được ghi nhận. Với `text` riêng, DM được gửi đồng bộ nên event sinh ra đã có `deliveredAt`. Với reply công khai và flow, chat worker cập nhật `deliveredAt` hoặc `failed` qua anchor; với AI reply, `processCommentAIReply` settle. Quy tắc: lỗi đầu tiên chỉ thắng khi chưa có `deliveredAt`; nếu một bước của flow công khai đã tới thì lỗi các bước sau không biến reply thành `failed`. `seenAt` chỉ áp dụng cho DM; `clickedAt` chỉ áp dụng cho nút hoặc magic link trong reply kiểu `flow`, và Instagram không theo dõi được click magic link.

**Bộ đếm và thống kê.** `repliesCount` tăng khi dispatch đã xếp xong, không chờ giao nhận. `sentCount` là số event đã tạo (gồm cả thất bại), `failedCount` là số event `failed`, còn `missedCount` và `moderatedCount` tăng theo số row thực sự được chèn. Các cột Sent/Delivered/Seen/Clicked/Failed trên danh sách đo **một nửa** của bình luận, do kênh quyết định: kênh có DM (Messenger, Instagram, TikTok) đo DM; Threads đo reply công khai và ẩn Seen/Clicked. Vì vậy một automation Messenger chỉ cấu hình reply công khai sẽ đọc 0 ở các cột giao nhận, dù View Analytics vẫn có dữ liệu công khai. Tỷ lệ Misses tính trên `repliesCount + missedCount`, không trên `sentCount`.

**Khóa Redis chính.**

| Khóa | TTL | Dùng cho |
| --- | --- | --- |
| `comment-live-post:{integrationId}:{postId}` | 7 ngày | Nhớ bài đăng Facebook đã biết là live để bình luận đến muộn hoặc lúc Graph lỗi vẫn nhận đúng live |
| `comment-automation:post-caption:{integrationId}:{postId}` | 10 phút (caption không đọc được: 60 giây) | Cache caption cho bộ lọc hashtag |
| `comment-moderation:{workspaceId}:{commentId}:{fingerprint}` | 10 phút | Cache verdict AI moderation dùng chung giữa các automation hỏi cùng câu |
| `comment-automation:missed-comments:{automationId}` | 30 phút | Khóa một lần chạy replay cho mỗi automation |
| `comment-automation:missed-comments:remaining:{automationId}` | Đến replay cuối + 30 phút | Bộ đếm replay còn lại và trạng thái "đang xử lý" |
| `comment-automation:missed-comments:pace:{channelType}:{integrationIdentifier}` | Theo booking | Xếp hàng thời gian replay theo tài khoản, 1 giây mỗi bình luận |
| `comment-automation:live-comments:pace:{channelType}:{integrationIdentifier}` | Theo booking | Xếp hàng thời gian bình luận live theo tài khoản |

**Lý do miss (`CommentAutomationMiss.reason`).** `outsideSchedule`, `postNotMatched`, `postHashtagNotMatched`, `postCaptionUnavailable`, `commentIsReply`, `keywordsNotMatched`, `mentionCountNotMatched`, `noImageAttachment`, `contactNotNew`, `alreadyRepliedOnPost`, `engagedOnOtherPost`, `moderated`. Bình luận bị AI kiểm duyệt ghi `moderated`; hide rule không ghi miss vì không chặn reply.

## Ghi chú vận hành

### Bình luận live

- **Nhận biết:** Instagram (cả hai biến thể) gửi field `live_comments` riêng và handler đặt `isLive`. Facebook không có field đó trên `feed`; worker đọc `live_broadcast_timestamp` từ attachment lookup của bình luận rồi ghi nhớ bài đăng live trong Redis 7 ngày (`comment-live-post:{integrationId}:{postId}`), nên bình luận đến muộn hoặc lúc Graph lỗi vẫn được nhận đúng. Threads và TikTok không có bình luận live.
- **Khớp:** automation `post.type = "live"` chỉ nhận bình luận live; `all` bỏ qua bình luận live; `postIds` khớp cả hai. Cờ `isLive` được truyền vào job automation và ghi `contentAttributes.isLiveComment` trên message.
- **Khả năng:** Facebook Live có đủ khả năng như bình luận thường. Instagram Live chỉ gửi được tin nhắn riêng, và chỉ trong lúc đang phát (worker lấy 4 giờ làm trần cửa sổ; Meta từ chối sau khi kết thúc và event ghi `failed`); không reply công khai, like, ẩn hay trì hoãn. Service ghim cấu hình khi ghi và worker cắt lại bằng `withLiveCapabilityLimits` cho row cũ.
- **Nhịp:** job `processCommentAutomation` của bình luận live được đặt delay trên timeline của tài khoản (`reserveLiveCommentWindow`): Facebook 5 bình luận/giây, Instagram 20 bình luận/giây. Nếu Redis lỗi, bình luận được xử lý ngay thay vì bị bỏ.
- **Đăng ký webhook:** Instagram Login chỉ gửi `live_comments` khi field này có trong `subscribed_fields`; khi tạo automation Instagram Live, service đăng ký bù cho tài khoản đã kết nối trước đó. Instagram qua Facebook cần bật `live_comments` một lần trên App Dashboard. Cả hai cần quyền bình luận ở mức Advanced Access như `comments`.

### Khác biệt kênh

| Khả năng | `messenger` | `instagram` (Instagram Login) | `instagramFacebook` | `threads` | `tiktok` |
| --- | --- | --- | --- | --- | --- |
| Reply công khai (`text`, `flow`, `AIAgent`) | Có | Có | Có | Có | Có |
| Tin nhắn riêng (DM) | Có, cửa sổ 7 ngày | Có, cửa sổ 7 ngày (live: 4 giờ) | Có, qua node Page, cửa sổ 7 ngày (live: 4 giờ) | Không có API DM | Có điều kiện: chỉ bình luận được TikTok gắn cờ high intent, cửa sổ 48 giờ, không hỗ trợ `flow` |
| Like bình luận | Có | Không có API; handler là no-op có log, form ẩn | Có | Không | Có |
| Ẩn bình luận (hide rule) | Có | Có | Có | Có, chỉ bình luận gốc | Có |
| Xoá bình luận (AI moderation) | Có | Có | Có | Không | Có |
| Dữ liệu attachment cho bộ lọc ảnh/GIF | `photo`, video, GIF; `onlyCommentsWithImage`; `hasImage`/`hasVideo`/`hasGif` | Không có attachment; hide theo text, kể cả `hasEmoji` | Không có attachment; hide theo text, kể cả `hasEmoji` | `media_type` và `gif_url`; `onlyCommentsWithImage`; `hasGif` (form không có `hasImage`/`hasVideo`) | Không có attachment; hide theo text, kể cả `hasEmoji` |
| Bình luận live | Có, suy ra từ `live_broadcast_timestamp`; đầy đủ khả năng | Có qua `live_comments`; chỉ DM, không reply công khai/like/ẩn/trì hoãn | Có qua `live_comments`; như Instagram Login | Không | Không |
| Retry `processCommentAutomation` và reply công khai | Mặc định (tối đa 2 lần thử) | Mặc định | Mặc định | 1 lần | 1 lần |

Ghi chú thêm về kênh:

- **Instagram Login và Instagram qua Facebook** là hai package và hai luồng gửi khác nhau, dù cùng ghi `ChannelType = "instagram"` ở phần còn lại của hệ thống. Instagram Login gửi DM qua `me/messages` trên `graph.instagram.com`; bản qua Facebook gửi qua `{pageId}/messages` trên `graph.facebook.com` (node IG từ chối edge `messages`). Like chỉ có ở bản qua Facebook. Cả hai package đang log dưới cùng tên module `integration-instagram`, nên khi điều tra lỗi hãy dựa vào host trong request (`graph.facebook.com` hay `graph.instagram.com`) hoặc đường dẫn stack.
- **Threads** không có DM, không like, không xoá, và chỉ ẩn được bình luận gốc. Reply công khai là kênh trả lời duy nhất, nên các cột giao nhận đo reply công khai; Seen/Clicked bị ẩn. Threads có `hasGif` nhờ `getReplyAttachment`.
- **TikTok** chỉ DM khi TikTok tự gắn cờ high intent; DM đi qua Comment-to-Message, cửa sổ 48 giờ. `flow` bị từ chối cho nhánh riêng vì TikTok chỉ cho một message neo theo bình luận. Tài khoản ở EEA, Thụy Sĩ và Anh có thể chỉ có quyền bình luận (không có Business Messaging): khi đó public reply, like, hide vẫn chạy, còn DM/private reply/Comment-to-Message bị từ chối sớm. TikTok cũng không có sửa bình luận; chỉ có thêm và xoá.
- **Ảnh/GIF:** Facebook đọc `attachment.type` của bình luận; Threads đọc `media_type` và `gif_url` của reply; Instagram và TikTok chỉ có text. Builder ẩn công tắc không hỗ trợ và service chuẩn hoá khi ghi, nên công tắc lạ chỉ còn ở row cũ hoặc do ghi thẳng vào DB.
- **Reply công khai chứa media:** Messenger nhận `attachment_url` cho bình luận công khai (chỉ attachment đầu tiên); Instagram chỉ nhận text nên bước media trong flow công khai sẽ lỗi `PAYLOAD_INVALID` và hiện `sendError`. Muốn gửi media khi trả lời bình luận, dùng nhánh riêng.

### Định dạng ID và chọn bài đăng

- **Facebook:** id bài đăng và bình luận là composite. `post_id` dạng `{pageId}_{storyId}`; `comment_id` dạng `{storyId}_{commentId}` kể cả với reply; `parent_id` luôn có mặt, và với bình luận gốc nó có thể khác `post_id` ở nửa đầu (bài ảnh trả về id album). Vì vậy `isCommentReply` chỉ so phần story id sau dấu `_`. Bộ chọn lưu `post_id` dạng composite cho bài đã đăng, quảng cáo và reel (reel dùng `post_id` của video, chỉ fallback về video id khi Facebook không trả `post_id`); người dùng có thể dán id trần, nên `matchPost` chuẩn hoá cả hai phía về story id.
- **Instagram (cả hai bản):** id bình luận và `media.id` là id trần, không composite; `normalizePostId` không đổi gì. Bộ chọn lưu đúng media id đó.
- **Threads:** id bài viết là media id số (`root_post.id`), không phải shortcode trên permalink. Bộ chọn bài đăng lấy qua `GET /me/threads` (một trang 100 bài, bỏ bài `REPOST_FACADE`); bài cũ hơn nhập bằng tab Post ID.
- **TikTok:** id là snowflake trần. `parent_comment_id = 0` là "không có parent" và được chuẩn hoá ở handler webhook. Người viết được nhận diện bằng `unique_identifier`, còn integration lưu theo `open_id`; vì vậy worker phải gọi API để lấy tên, avatar và cờ `owner` trước khi tạo liên hệ.

### Phạm vi tài khoản, cấu hình và vận hành

- **Phạm vi tài khoản:** `CommentAutomation.inboxId` chọn đúng Page/Instagram/Threads/TikTok account mà automation trả lời; `NULL` nghĩa là mọi tài khoản của kênh. Service kiểm tra tài khoản thuộc đúng loại kênh và workspace khi ghi; xóa tài khoản dùng `onDelete: cascade` để không âm thầm nới rộng phạm vi. Khi workspace có từ hai tài khoản cùng kênh, builder bắt chọn tài khoản hoặc "All accounts" trước khi lưu; các bộ chọn bài đăng và replay bình luận bị lỡ cũng lọc theo tài khoản. Một điểm cần lưu ý: id bài đăng không được đối chiếu với tài khoản ở phía server, nên API caller ghép sai `inboxId` với bài đăng của tài khoản khác sẽ tạo automation không bao giờ chạy.
- **Chuẩn hoá cấu hình:** builder ẩn công tắc kênh không hỗ trợ; service cũng chuẩn hoá khi ghi (tắt bộ lọc ảnh trên Instagram, bỏ trên TikTok, ép action AI moderation sang `hide` trên Threads, tắt AI moderation cho Instagram Live, áp giới hạn live). Worker vẫn phòng thủ lần nữa khi đọc row cũ bằng `withLiveCapabilityLimits` và các kiểm tra khả năng.
- **Quan sát:** mọi lần bỏ qua có log `Comment automation skipped` kèm `automationId`, `commentId`, `postId`, `reason`; năng lực không hỗ trợ có log riêng; lỗi gửi reply đi vào Error Logs của workspace qua `logProviderError` và vào event `failed` của automation. Job `processCommentAutomation` trả về `void` nên BullMQ luôn ghi `returnValue: null`; muốn biết kết quả phải đọc event/miss/log, không đọc return value. Trang View Analytics theo automation hiện có ở bảng Facebook, Instagram và TikTok; Threads chỉ có các cột thống kê trên danh sách.
- **Tag tracking:** khi bật `options.trackUserTags`, trước vòng lặp worker đếm số tài khoản được gắn thẻ trong bình luận (một lần cho cả bình luận, trước dedup) rồi cộng dồn vào `Contact.totalTagged`/`totalNewTagged` cho `{{total_tagged}}`/`{{total_new_tagged}}`. Chỉ Facebook có danh sách tag thật từ `message_tags`; Instagram, Threads và TikTok parse `@handle` từ text.
- **Khối lượng ghi:** một bình luận được đưa cho mọi automation active cùng tài khoản (và automation không gắn tài khoản), nên số miss có thể là `N-1` cho `N` automation. Worker gom miss thành một lệnh insert cho mỗi bình luận và không dọn các row này; đây là lựa chọn có chủ đích để bảng Misses luôn giải thích được.
- **Lưu trữ và giới hạn:** event `sent` giữ suốt đời automation, event `failed` bị dọn sau 30 ngày nên cột Failed là bộ đếm lifetime còn danh sách drill-down chỉ còn 30 ngày. Miss và moderation log không bị dọn. Bình luận live được xếp nhịp 5 bình luận/giây với Facebook và 20 bình luận/giây với Instagram; replay bình luận bị lỡ chạy 1 bình luận/giây mỗi tài khoản.
- **Public API:** ngoài giao diện, automation và thao tác liên quan có mặt ở Public API/CLI/MCP qua các endpoint `/v1/fb-comments`, `/v1/ig-comments`, `/v1/threads-comments`, `/v1/tiktok-comments`, `/v1/comment-automations/*` (gồm `processMissedComments`, `listModerationLogs`, `getModerationSummary`) và các thống kê theo khoảng của analytics; scope là `automation` và `analytics`.

## Nguồn và tài liệu liên quan

**Tài liệu.**

- [docs/comment-automation.md](../../comment-automation.md) — tài liệu chuyên sâu: bảng, luồng, tùy chọn cấu hình, phạm vi tài khoản, kiểu reply, analytics, misses, moderation, tag tracking, hashtag, replay, live và danh sách lỗi/pitfall đã biết.
- [Bản đồ workflow](README.md), [Kiến trúc hệ thống](../architecture.md) — vị trí của workflow này trong toàn hệ thống.
- [Tiếp nhận tin nhắn](inbound-messages.md) — route `/integrations/...`, xác thực webhook và cách lưu tin nhắn nói chung.
- [AI trả lời](ai-replies.md) — sinh nội dung cho `commentAIReply`, `generateAIReplyText` và điểm khác với pipeline DM.
- [Thực thi flow](flow-runtime.md) — `commentAnchor`, `sendFlow`, smart delay và giới hạn anchor.
- [Gửi ra và chiến dịch](outbound-campaigns.md) — worker `chat`, send qua kênh, quota, retry và ưu tiên.
- [Realtime](realtime.md) — sự kiện message được đẩy về giao diện.
- [docs/inbound-webhooks.md](../../inbound-webhooks.md) — đường vào riêng cho hệ thống ngoài, ngoài phạm vi trang này.

**Mã nguồn.**

- Webhook và integration: [messenger webhook.ts](../../../integrations/messenger/src/handlers/webhook.ts), [instagram webhook.ts](../../../integrations/instagram/src/handlers/webhook.ts), [instagram-facebook webhook.ts](../../../integrations/instagram-facebook/src/handlers/webhook.ts), [threads webhook.ts](../../../integrations/threads/src/handlers/webhook.ts), [tiktok webhook.ts](../../../integrations/tiktok/src/handlers/webhook.ts), [route webhook của builder](<../../../apps/builder/src/app/integrations/[...integration]/route.ts>)
- Tiếp nhận: [received-message.ts](../../../apps/worker/src/integration/handlers/received-message.ts) (`receiveComment`, `updateIncomingComment`, `deleteIncomingComment`)
- Vòng lặp automation: [comment-automation/index.ts](../../../apps/worker/src/integration/handlers/comment-automation/index.ts), [automation-matching.ts](../../../apps/worker/src/integration/handlers/comment-automation/automation-matching.ts), [moderation.ts](../../../apps/worker/src/integration/handlers/comment-automation/moderation.ts), [public-reply.ts](../../../apps/worker/src/integration/handlers/comment-automation/public-reply.ts), [private-reply.ts](../../../apps/worker/src/integration/handlers/comment-automation/private-reply.ts), [deferred-private-reply.ts](../../../apps/worker/src/integration/handlers/comment-automation/deferred-private-reply.ts), [hide-comments.ts](../../../apps/worker/src/integration/handlers/comment-automation/hide-comments.ts), [record.ts](../../../apps/worker/src/integration/handlers/comment-automation/record.ts), [replay-priority.ts](../../../apps/worker/src/integration/handlers/comment-automation/replay-priority.ts), [ai-reply.ts](../../../apps/worker/src/integration/handlers/comment-automation/ai-reply.ts), [comment-attachment.ts](../../../apps/worker/src/integration/handlers/comment-automation/comment-attachment.ts), [post-caption.ts](../../../apps/worker/src/integration/handlers/comment-automation/post-caption.ts), [live-comment.ts](../../../apps/worker/src/integration/handlers/comment-automation/live-comment.ts), [comment-tags.ts](../../../apps/worker/src/integration/handlers/comment-automation/comment-tags.ts)
- Worker và helper: [integration/worker.ts](../../../apps/worker/src/integration/worker.ts), [low/worker.ts](../../../apps/worker/src/low/worker.ts), [ai-agent/worker.ts](../../../apps/worker/src/ai-agent/worker.ts), [chat/worker.ts](../../../apps/worker/src/chat/worker.ts), [tiktok-high-intent-comment.ts](../../../apps/worker/src/integration/handlers/tiktok-high-intent-comment.ts), [lib/comment-moderation.ts](../../../apps/worker/src/lib/comment-moderation.ts), [lib/comment-automation-anchor.ts](../../../apps/worker/src/lib/comment-automation-anchor.ts)
- Nghiệp vụ, dữ liệu, phân tích, queue: [comment-automation/service.ts](../../../packages/business/src/comment-automation/service.ts), [account-scope.ts](../../../packages/business/src/comment-automation/account-scope.ts), [post-target.ts](../../../packages/business/src/comment-automation/post-target.ts), [schema/comment-automation.ts](../../../packages/database/src/schema/comment-automation.ts), [schema/comment-automation-reply.ts](../../../packages/database/src/schema/comment-automation-reply.ts), [schema/comment-automation-event.ts](../../../packages/database/src/schema/comment-automation-event.ts), [schema/comment-automation-miss.ts](../../../packages/database/src/schema/comment-automation-miss.ts), [schema/comment-moderation-log.ts](../../../packages/database/src/schema/comment-moderation-log.ts), [partials/comment-automation.ts](../../../packages/database/src/partials/comment-automation.ts), [partials/comment-automation-miss.ts](../../../packages/database/src/partials/comment-automation-miss.ts), [comment-automation-analytics.service.ts](../../../packages/analytics/src/services/comment-automation-analytics.service.ts), [queues/integration/index.ts](../../../packages/worker-config/src/queues/integration/index.ts), [queues/ai-agent/index.ts](../../../packages/worker-config/src/queues/ai-agent/index.ts), [queues/low/index.ts](../../../packages/worker-config/src/queues/low/index.ts)
- Builder: [fb-comments](../../../apps/builder/src/features/fb-comments), [ig-comments](../../../apps/builder/src/features/ig-comments), [threads-comments](../../../apps/builder/src/features/threads-comments), [tiktok-comments](../../../apps/builder/src/features/tiktok-comments), [shared/comment-automation](../../../apps/builder/src/features/shared/comment-automation), [missed-comments/process-missed-comments.ts](../../../apps/builder/src/features/shared/comment-automation/lib/missed-comments/process-missed-comments.ts), [shared/comment-automation/api/public.ts](../../../apps/builder/src/features/shared/comment-automation/api/public.ts), [analytics/api/public-comment-automation.ts](../../../apps/builder/src/features/analytics/api/public-comment-automation.ts)
- Kiểm thử: [apps/worker/__tests__/comment-automation.test.ts](../../../apps/worker/__tests__/comment-automation.test.ts)
- Skill nội bộ: [.agents/skills/comment-automation/SKILL.md](../../../.agents/skills/comment-automation/SKILL.md)
