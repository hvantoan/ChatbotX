# Kiến trúc hệ thống InboxOS

Tài liệu này là bản đồ tổng thể của InboxOS: các ứng dụng, tầng dữ liệu, hàng đợi, sự kiện và các đường vào hệ thống. Đây là điểm bắt đầu cho kỹ sư mới; cách hệ thống vận hành theo từng kịch bản nằm ở [Bản đồ workflow](workflows/README.md).

## Tóm tắt

InboxOS là nền tảng chatbot và hộp thư đa kênh: kết nối các kênh nhắn tin (WhatsApp, Messenger, Instagram, Threads, TikTok, Telegram, Zalo, LINE, email, webchat, API), lưu liên hệ và hội thoại, chạy flow tự động, AI agent, chiến dịch broadcast/sequence, webhook và API công khai.

Mã nguồn là một monorepo **pnpm + Turborepo**. Runtime gồm bốn nhóm chính:

- **`apps/builder`** — ứng dụng Next.js 16 (App Router, React 19): giao diện sản phẩm, server actions, oRPC cho trình duyệt, Public API (`/api/v1/*`), webhook của kênh (`/integrations/*`) và các trang công khai (webchat, web shop, form, minigame…).
- **`apps/worker`** — các consumer BullMQ: tiếp nhận tin nhắn, thực thi flow, gửi tin, AI, trigger, webhook, broadcast, sequence, cron và các job nền.
- **`apps/realtime`** — cổng WebSocket (uWebSockets.js) đọc Redis Streams và đẩy sự kiện tới từng tab trình duyệt hoặc khách webchat.
- **Các dịch vụ phụ trợ** — `apps/javascript-executor` chạy JavaScript của flow step trong isolated-vm; `apps/zalo-personal-gateway` giữ phiên Zalo cá nhân; `apps/mcp-server` và `apps/cli` đưa Public API tới agent.

Hạ tầng dữ liệu gồm **PostgreSQL** (Drizzle ORM, pgvector, TimescaleDB cho tin nhắn/tệp đính kèm), **Redis** (BullMQ, Streams, cache, lock) và **lưu trữ S3 tương thích** cho media.

## Thành phần runtime

| Thành phần | Vai trò chính | Điểm vào / cổng mặc định |
| --- | --- | --- |
| [`apps/builder`](../../apps/builder) | UI, Server Components, server actions, oRPC, Public API, webhook kênh, trang công khai | `http://localhost:3123` |
| [`apps/worker`](../../apps/worker) | Tiêu thụ hàng đợi BullMQ; chạy flow, AI, gửi tin, trigger, broadcast, sequence, cron | Không mở cổng HTTP; chạy theo chế độ worker |
| [`apps/realtime`](../../apps/realtime) | Gateway WebSocket cho thành viên workspace và khách webchat | `1999` (`/rt/workspaces/:workspaceId`, `/rt/guests/:guestConversationId`) |
| [`apps/javascript-executor`](../../apps/javascript-executor) | HTTP service chạy mã JavaScript của flow step trong isolated-vm | `3210` |
| [`apps/zalo-personal-gateway`](../../apps/zalo-personal-gateway) | Quản lý phiên và proxy cho tài khoản Zalo cá nhân | `3220` |
| [`apps/mcp-server`](../../apps/mcp-server) | MCP server sinh công cụ từ Public API; builder proxy `/mcp/*` tới đây | Theo cấu hình MCP |
| [`apps/cli`](../../apps/cli) | CLI `inboxos`, nạp OpenAPI để sinh lệnh động | Dòng lệnh |

Mỗi ứng dụng có `package.json` và biến môi trường riêng; các biến dùng chung nằm trong `.env.example` ở gốc repo. Build và kiểm tra dùng `pnpm build`, `pnpm lint`, `pnpm check-types`, `pnpm test` (xem [AGENTS.md](../../AGENTS.md)).

## Bản đồ kho mã

| Thư mục | Nội dung |
| --- | --- |
| `apps/builder/src/features/` | Feature module theo chiều dọc: `actions/`, `api/`, `queries/`, `components/`, `schema/`. Mỗi feature có `api/public.ts` cho Public API (invariant agent-first). |
| `apps/builder/src/app/` | Route của Next.js: trang `/space/[workspaceId]/...`, `/api/*`, `/rpc`, `/integrations/*`, `/mcp/*` (proxy), trang công khai. |
| `apps/worker/src/` | Consumer theo hàng đợi (`integration`, `chat`, `low`, `ai-agent`, `trigger`, `webhook`, `schedule`, `heavy`, …) và handler tương ứng. |
| `integrations/` | Mỗi package một kênh hoặc nhà cung cấp (WhatsApp, Messenger, TikTok, Zalo, LINE, SMTP…; OpenAI, Google Sheets, Google Ads, Shopify, WooCommerce…). |
| `packages/business` | Quy tắc nghiệp vụ, service, cache invalidation, phát sự kiện. Là tầng bắt buộc giữa app/API và dữ liệu. |
| `packages/database` | Schema Drizzle, migration, repository, sharding tin nhắn, partials và types. |
| `packages/flow-config` | Định nghĩa node/step, schema publish, channel rules, FlowSpec DSL và compiler. |
| `packages/worker-config` | Tên/định nghĩa hàng đợi, job type, kết nối Redis hot/bulk, job options mặc định. |
| `packages/ai`, `packages/automated-response`, `packages/decision-config` | Lớp AI provider/model, pipeline tự động trả lời, định tuyến quyết định. |
| `packages/sdk`, `packages/channel-registry` | Hợp đồng tích hợp kênh và registry ghép các package `integrations/*`. |
| `packages/events`, `packages/event-bus` | Phát sự kiện trigger/webhook và event bus Redis Streams cho analytics, MAC, lỗi. |
| `packages/realtime-protocol`, `packages/redis`, `packages/auth`, `packages/filesystem`, `packages/analytics` | Giao thức realtime, kết nối Redis/cache, xác thực, lưu trữ, chỉ số. |

Bảng layout đầy đủ và các invariant bắt buộc nằm trong [AGENTS.md](../../AGENTS.md) và [docs/agents/invariants.md](../agents/invariants.md).

## Kiến trúc runtime

```mermaid
flowchart LR
  subgraph Clients["Máy khách và đối tác"]
    UI["Builder UI<br/>Next.js"]
    Mobile["Mobile app"]
    Agent["Agent / CLI / MCP client"]
    Provider["Kênh nhắn tin<br/>và nhà cung cấp ngoài"]
    External["Hệ thống ngoài<br/>CRM, cửa hàng, form"]
  end

  subgraph Runtime["Runtime InboxOS"]
    Builder["apps/builder<br/>RSC, server actions,<br/>oRPC /rpc, Public API /api,<br/>webhook /integrations"]
    Worker["apps/worker<br/>BullMQ consumers"]
    Realtime["apps/realtime<br/>WebSocket gateway"]
    JSExec["apps/javascript-executor"]
    ZaloGW["apps/zalo-personal-gateway"]
    MCPServer["apps/mcp-server"]
  end

  subgraph Infra["Hạ tầng dữ liệu"]
    PG[("PostgreSQL<br/>pgvector + TimescaleDB")]
    Redis[("Redis<br/>queues, streams,<br/>cache, locks")]
    S3[("Object storage<br/>S3-compatible")]
  end

  LLM["Nhà cung cấp AI<br/>OpenAI, Claude, Gemini, ..."]

  UI --> Builder
  Mobile --> Builder
  Agent --> Builder
  Agent --> MCPServer
  MCPServer --> Builder
  Provider -->|"webhook"| Builder
  Provider -->|"webhook"| ZaloGW
  External -->|"inbound webhook"| Builder

  Builder --> PG
  Builder --> Redis
  Builder --> S3
  Builder -->|"XADD rt:{shard}"| Redis

  Worker -->|"consume"| Redis
  Worker --> PG
  Worker --> S3
  Worker -->|"gọi provider API"| Provider
  Worker --> LLM
  Worker -->|"flow step JS"| JSExec
  Worker -->|"Zalo personal"| ZaloGW

  ZaloGW -->|"webhook sự kiện"| Builder
  Realtime -->|"XREAD rt:{shard}"| Redis
  Realtime -->|"WebSocket"| UI
  Realtime -->|"WebSocket"| Mobile
```

Các luồng bất đồng bộ đi qua Redis: builder và worker đẩy job vào BullMQ; worker ghi kết quả vào PostgreSQL, gọi provider, rồi phát sự kiện realtime hoặc event bus. Realtime **không** đọc PostgreSQL — nó chỉ đọc Redis Streams và chuyển tiếp sự kiện; dữ liệu chuẩn vẫn phải được client tải lại từ API khi reconnect.

## Các đường vào hệ thống

| Đường vào | Nơi nhận | Xác thực | Ghi chú |
| --- | --- | --- | --- |
| Trang web (RSC) | `apps/builder/src/app/space/[workspaceId]/...` | Cookie phiên Better Auth + `resolveWorkspaceAccess` | Đọc bằng Server Component; thay đổi bằng server action hoặc oRPC. |
| Server action | `apps/builder/src/features/<x>/actions/*` | `workspaceActionClient` (next-safe-action) | Dùng cho form/mutation nội bộ; phải invalidate TanStack Query trước khi điều hướng. |
| oRPC nội bộ | `POST /rpc` (`app/rpc/[...rest]`) | `authorizedAPI` + session cookie | Toàn bộ `router` của builder; dùng bởi TanStack Query phía client. |
| Public API | `/api/v1/*` (`app/api/[...rest]`) | Workspace API token, channel API token hoặc mobile JWT | Chỉ phục vụ `publicRouter`; OpenAPI tại `/api/public-spec.json`. |
| Webhook kênh | `/integrations/<channel>/webhook/...` | Chữ ký/verify token của provider (do integration xử lý) | Xác minh rồi enqueue job vào `integration`; không xử lý nặng trong request. |
| Inbound webhook | `POST /api/hooks/{token}` | Token `iwh_...` nằm trong URL | Nhận JSON từ hệ thống ngoài, tạo/tìm liên hệ và chạy hành động; xem [docs/inbound-webhooks.md](../inbound-webhooks.md). |
| MCP | `/mcp/*` (proxy) → `apps/mcp-server` | OAuth 2.1 / token MCP | Công cụ sinh từ Public API và annotation `x-mcp`; xem [docs/mcp-oauth.md](../mcp-oauth.md). |
| CLI | `inboxos` → Public API | Token cấu hình trong CLI | Lệnh sinh động từ OpenAPI; không phải nguồn API riêng. |
| Trang công khai | `/r`, `/l`, `/shop`, `/webchat`, `/minigames`, `/leaderboards`, `/booking`, `/unsubscribe`, … | Không cần phiên; dùng capability token/URL ký | Danh sách allowlist nằm ở `apps/builder/src/lib/public-routes.ts`, được kiểm tra bởi `apps/builder/src/proxy.ts`. |

```mermaid
flowchart TD
  Browser["Trình duyệt"] -->|"GET trang"| RSC["Server Component"]
  Browser -->|"mutation form"| SA["Server Action"]
  Browser -->|"đọc/ghi client"| RPC["oRPC /rpc"]
  Agent["Agent, CLI, tích hợp"] -->|"Bearer token"| API["Public API /api/v1/*"]
  Provider["Kênh / hệ thống ngoài"] -->|"webhook"| Hook["/integrations/* hoặc /api/hooks/*"]

  RSC --> Svc["@inboxos.io/business"]
  SA --> Svc
  RPC --> Svc
  API --> Svc
  Hook -->|"enqueue"| Q["BullMQ"]
  Q --> Worker["apps/worker"]
  Worker --> Svc

  Svc --> Repo["@inboxos.io/database repositories"]
  Repo --> DB[("PostgreSQL")]
  Svc -->|"media"| S3[("Object storage")]
  Svc -.->|"emit"| Bus["Event bus / realtime stream"]
  Svc -.->|"enqueue job"| Q
```

### Quy tắc phân tầng

Chuỗi bắt buộc là **`action | API handler → service (@inboxos.io/business) → repository (@inboxos.io/database/repositories) → DB`**. Code trong `apps/` và `integrations/` không được import `db` trực tiếp (lint kiểm tra); mọi quy tắc nghiệp vụ, cache invalidation và phát sự kiện nằm ở `packages/business`.

Một số hệ quả quan trọng khi thêm tính năng:

- **Agent-first:** mọi thao tác mới, kể cả thao tác trả kết quả (link, preview, test run, thống kê, export, sinh AI), phải có procedure trong `features/<x>/api/public.ts` trước, UI gọi lại chính chức năng đó. Sau đó cập nhật CLI/MCP theo quy trình `cli-mcp-docs`.
- **Public API và UI dùng chung service:** không viết hai nhánh logic cho hai đường vào.
- **MCP:** OpenAPI là nguồn công cụ; annotation `mcpSpec` quyết định visibility, scope và HITL policy. Không tự tay liệt kê tool.
- **Edge instrumentation:** không đưa code chỉ chạy Node (`node:crypto`, `fs`, `process.*`…) vào module mà router oRPC của builder kéo vào; tách thành subpath riêng. Xem invariant 25 trong [AGENTS.md](../../AGENTS.md).

### Public API, CLI và MCP

- Procedure công khai khai báo route `/v1/...`, method, input/output zod, lỗi và metadata MCP. OpenAPI được sinh lại từ `publicRouter` tại `/api/public-spec.json`; handler OpenAPI gắn prefix `/api`, nên URL đầy đủ là `/api/v1/...`.
- Xác thực Public API là workspace API token (hash SHA-256, permission `full`/`read_only`, scopes theo vùng tài nguyên), channel API token hoặc mobile JWT. Middleware `workspaceTokenAuthMidddleware` và `channelApiTokenAuthMidddleware` giữ đúng tên có ba chữ `d` (invariant 1).
- Idempotency key được hỗ trợ cho các request ghi qua header `Idempotency-Key`; replay trả lại kết quả cũ thay vì chạy lại. Xem [docs/developer/workspace-api-tokens.md](../developer/workspace-api-tokens.md).
- `apps/cli` và `apps/mcp-server` **không** giữ danh sách lệnh/tool riêng: chúng đọc OpenAPI/public API catalog và lọc theo token. Vì vậy một procedure công khai tự động xuất hiện ở cả hai bề mặt (sau khi build/refresh).

## Hàng đợi và worker

Worker dùng **BullMQ trên Redis**. Tên hàng đợi và job type nằm trong `packages/worker-config`; mỗi consumer nằm trong `apps/worker/src/<worker>/`. Các hàng đợi chia thành hai nhóm kết nối, có thể trỏ tới hai Redis khác nhau bằng `REDIS_QUEUE_URL` (hot) và `REDIS_QUEUE_BULK_URL` (bulk); sequence scheduler dùng kết nối riêng qua `REDIS_SEQUENCE_URL`.

```mermaid
flowchart LR
  Producer["Builder / worker khác"] -->|"Queue.add"| HotQ[("Redis queue — hot")]
  Producer -->|"Queue.add"| BulkQ[("Redis queue — bulk")]
  Producer -->|"producer"| SeqQ[("Redis sequence<br/>256 bucket")]

  HotQ --> IntW["integration worker"]
  HotQ --> ChatW["chat worker"]
  HotQ --> LowW["low worker"]
  HotQ --> NotifW["notification worker"]

  BulkQ --> AIW["aiAgent worker"]
  BulkQ --> TrigW["trigger worker"]
  BulkQ --> HookW["webhook worker"]
  BulkQ --> HeavyW["heavy worker"]
  BulkQ --> SchedW["schedule worker"]
  BulkQ --> OtherW["default, template,<br/>marketingMessage, profileSnapshot,<br/>leaderboard"]

  SeqQ --> SeqW["sequence producer + consumer"]
  IntW -->|"sendFlowMessage"| ChatW
  ChatW -->|"gọi API kênh"| Provider["Kênh nhắn tin"]
  SchedW -->|"broadcast, cron"| IntW
```

| Hàng đợi | Nhóm | Consumer | Công việc tiêu biểu |
| --- | --- | --- | --- |
| `integration` | hot | `integration` | Tin nhắn vào, comment, postback/quick reply, mỗi node/step flow (`sendFlow`), resume wait, challenge, trạng thái tin có `continuesFlow`, sync cửa hàng, sự kiện kênh. |
| `chat` | hot | `chat` | Gửi tin ra kênh (`sendChannelMessage`, `sendFlowMessage`), template, typing, sửa/xoá tin, kiểm tra automated response phía outbound. |
| `low` | hot | `low` | Việc bookkeeping: echo tin nhắn, đánh dấu đã đọc, trạng thái giao nhận, mirror tệp/avatar, replay comment bị lỡ. |
| `notification` | hot | `notification` | Push notification qua Expo. |
| `callTranscription`, `whatsappVoipSignaling` | hot | `integration` | Bản ghi cuộc gọi và tín hiệu VoIP WhatsApp. |
| `aiAgent` | bulk | `ai-agent` | Automated response, AI file/embedding, tóm tắt hội thoại, comment AI, Master Agent. |
| `trigger` | bulk | `trigger` | Đánh giá và thực thi trigger. |
| `webhook` | bulk | `webhook` | Gọi webhook ra hệ thống ngoài. |
| `heavy` | bulk | `heavy` | Tác vụ nặng: sinh/sửa ảnh AI, STT/TTS, trích text, tối ưu ảnh… |
| `schedule` | bulk | `schedule` | Job định kỳ: broadcast, recurring, sweep, purge, refresh token, phân phối marketing message. |
| `default` | bulk | `default` | Export, import, bulk tag, audit log, đồng bộ catalog, xử lý inbound webhook request, gửi appointment reminder… |
| `template` | bulk | `default` | Cài đặt/đồng bộ/gỡ template. |
| `marketingMessage` | bulk | `marketing-message` | Các bước của chiến dịch Facebook Marketing Messages. |
| `profileSnapshot`, `leaderboard` | bulk | `low` (dùng chung tiến trình worker `low`) | Ảnh chụp hồ sơ liên hệ, tính điểm leaderboard. |
| `quota` | bulk | `quota-worker` của bản enterprise (không nằm trong repo OSS) | Hợp đồng giữa hai repo: phát quyền lợi gói (`publishEntitlements`), đồng bộ feature flag. |
| `sequenceScheduler` | riêng | sequence producer/consumer | Phân phối tin sequence theo 256 bucket với Redlock. |

Một số đặc điểm vận hành quan trọng:

- **Mặc định BullMQ:** `attempts: 2`, backoff exponential 5 giây; job hoàn thành/thất bại được giữ theo cấu hình từng queue. Một số queue ghi đè attempts/lock/priority riêng.
- **Chế độ worker:** `worker standalone` (mặc định trong image: core + schedule + sequence), `worker core` (không cron/sequence, dùng khi dev), `worker <name>` (cô lập một nhóm, ví dụ `heavy`), `worker all` (mỗi worker một tiến trình). Schedule và sequence cố ý không nằm trong `core` để dev không chạy cron/send thật.
- **Khóa job dài:** integration giữ lock 10 phút; heavy ít nhất 5 phút, do đó job bị bỏ dở sẽ được BullMQ giao lại sau khi lock hết hạn.
- **Thứ tự ưu tiên trên `integration`:** live traffic (không priority) → broadcast/sequence (priority 5) → missed-comment replay (priority 10). Job tiếp theo của một flow đang chạy vẫn là live để flow không bị bỏ nửa chừng khi tải cao.
- **Chặn theo workspace:** consumer dùng `withBlockedOwnerGuard`; owner bị chặn thì job trả về ngay, không retry, không dead-letter.
- **Kích thước pool:** `DATABASE_POOL_MAX`/`SHARD_POOL_MAX`; cần thỏa `replicas × (DATABASE_POOL_MAX + shards × SHARD_POOL_MAX) ≤ max_connections`. Xem [docs/scaling-messaging.md](../scaling-messaging.md).
- **Quan sát:** integration worker log độ sâu `integration`/`chat`/`low` mỗi 60 giây; job lỗi ghi error log và analytics. `/api/health` trả version/commit của builder.

## Dữ liệu, tenancy và lưu trữ

### PostgreSQL

- **Drizzle ORM** là nguồn schema duy nhất (`packages/database/src/schema`), migration sinh bằng `pnpm --filter @inboxos.io/database make:migration <name>` và **không tự động apply** — phải sinh, đọc SQL và chờ phê duyệt trước khi chạy `db:migrate`. `db:check-drift` (nằm trong `pnpm lint`) chặn schema và migration lệch nhau.
- Các nhóm bảng lớn: auth/tenant/workspace, inbox và tích hợp kênh, contact/contactInbox, conversation/message/attachment, flow và flow version, broadcast/sequence, AI, template, ecommerce/order/product, pipeline, comment automation, webhook, error log/analytics.
- **Tin nhắn và tệp đính kèm** là bảng TimescaleDB hypertable, chia chunk 7 ngày, nén sau 30 ngày (theo `(workspaceId, conversationId)`); shard registry định tuyến ghi theo hash workspace và đọc theo khoảng thời gian. Xem [ADR 0002](../adr/0002-message-hypertable-sharding.md).
- **pgvector** phục vụ tìm kiếm AI file/embedding hội thoại; các bảng/partial liên quan nằm trong schema AI.
- **Partial** (ví dụ `messageStatus`, `triggerType`, `workspaceApiTokenScopes`) là nguồn enum/validation dùng chung giữa database, business và builder.

### Redis

Redis đảm nhiệm nhiều vai trò, có thể tách bằng URL riêng (tất cả đều fallback về `REDIS_URL`):

| Vai trò | Biến môi trường | Dùng cho |
| --- | --- | --- |
| Queue hot | `REDIS_QUEUE_URL` | `integration`, `chat`, `low`, `notification`, `callTranscription`, `whatsappVoipSignaling` |
| Queue bulk | `REDIS_QUEUE_BULK_URL` | `aiAgent`, `heavy`, `default`, `schedule`, `trigger`, `webhook`, `quota`, `profileSnapshot`, `leaderboard`, `marketingMessage`, `template` |
| Sequence | `REDIS_SEQUENCE_URL` | zset + Redlock của sequence scheduler |
| Cache / lock / MAC | `REDIS_CACHE_URL` | cache, distributed lock, bloom filter (`BF.RESERVE`/`BF.ADD` — cần Redis 8, Dragonfly hoặc Valkey có `valkey-bloom`) |
| Event streams | `REDIS_QUEUE_URL` | `events:message`, `flow:events`, `events:analytics-dashboard`, `events:error-log` |
| Realtime streams | `REDIS_REALTIME_URL` | `rt:{shard}` và marker thu hồi thành viên |

Không đặt `REDIS_REALTIME_URL` chỉ ở một phía producer hoặc gateway; stream sẽ tách đôi và realtime mất sự kiện. Xem [docs/realtime.md](../realtime.md) và [docs/scaling-messaging.md](../scaling-messaging.md).

### Object storage

Media và tệp do builder/worker tải lên nằm trong S3 tương thích (RustFS khi chạy local), truy cập qua presigned URL hoặc route `/media/*`/`/storage/*`; worker mirror tệp từ kênh vào storage khi cần. Không lưu binary lớn trực tiếp trong PostgreSQL.

### Tenancy và cô lập dữ liệu

- **Tenant** là đơn vị white-label (reseller); `ROOT_TENANT_ID = "1"` là nền tảng. `User.tenantId` xác định tenant; email chỉ unique *trong tenant*. `Workspace.tenantId` được suy ra từ owner qua `workspaceService.resolveTenantForOwner`, không lấy từ request.
- **Workspace** là ranh giới dữ liệu chính. Cô lập hiện dựa trên **quy ước tường minh**: mọi repository nhận và lọc theo `workspaceId`; PostgreSQL Row-Level Security chưa bật (ADR 0003). Vì vậy mọi truy vấn mới phải mang `workspaceId`, kể cả khi đã có id của bản ghi con.
- **Support access** là membership tổng hợp trong bộ nhớ, không ghi `WorkspaceMember`; mọi cổng thành viên đi qua `resolveWorkspaceAccess`. Xem [docs/support-access.md](../support-access.md).
- **Xoá workspace/người dùng** chạy nền qua worker (`purgeWorkspaces`, `purgeDeletedUsers`) với drain có giới hạn; mọi bảng/FK mới phải theo quy ước purge. Xem [docs/resource-deletion-log.md](../resource-deletion-log.md) và kỹ năng `workspace-purge`.
- **Quota** là một nguồn duy nhất ở `UserQuota` của owner; workspace đã hết trial chỉ còn đọc/xoá (các thao tác cần tiếp tục sau hết hạn dùng `workspaceActionClientAllowExpired`) — invariant 11, 12, 14.

## Sự kiện, realtime và tự động hoá

InboxOS dùng ba cơ chế khác nhau cho ba loại "sự kiện":

```mermaid
flowchart LR
  Svc["Service trong @inboxos.io/business"] -->|"emit (event bus)"| Bus[("Redis Streams<br/>events:message, flow:events,<br/>events:analytics-dashboard,<br/>events:error-log")]
  Bus -->|"consumer group"| EventsW["apps/worker — events worker"]
  EventsW --> Analytics["Analytics, MAC, error log"]

  Svc -->|"emitTrigger / emitWebhook"| Queue[("trigger queue<br/>webhook queue")]
  Queue --> TrigW["trigger worker / webhook worker"]
  TrigW --> Action["Hành động trigger: flow, sequence, tag, ...<br/>hoặc gọi HTTP webhook"]

  Svc -->|"XADD rt:{shard}"| RT[("Redis Streams realtime")]
  RT --> GW["apps/realtime"]
  GW -->|"WebSocket"| Socket["Builder tab / khách webchat"]
```

1. **Event bus (analytics và quan sát):** các sự kiện như tin nhắn nhận/gửi, lỗi, sự kiện flow được ghi vào Redis Streams và xử lý bởi `apps/worker/src/events`. Consumer group giữ ít nhất một bản giao; stream có `MAXLEN` hữu hạn (ví dụ `events:message` 100.000 bản ghi), nên đây là kênh analytics/telemetry, không phải kho dữ liệu chuẩn. Xem [docs/scaling-messaging.md](../scaling-messaging.md).
2. **Trigger và webhook:** emitter trong `packages/events` kiểm tra trigger/webhook đang hoạt động rồi đẩy job vào `triggerQueue`/`webhookQueue`. Khi chạy trong worker, emitter chủ động bỏ qua để tránh vòng lặp sự kiện. Chi tiết ở [workflow trigger và webhook](workflows/triggers-and-webhooks.md).
3. **Realtime:** service gọi `queueWorkspaceRealtimeEvent`/`publishWorkspaceRealtimeEvent` để ghi bản ghi vào `rt:{shard}`; gateway realtime đọc stream, lọc theo workspace/thành viên/khách và đẩy qua WebSocket. Stream chỉ giữ khoảng 5 phút/10.000 bản ghi; client reconnect bằng `lastSeq`, nếu hụt thì nhận mã đóng yêu cầu resync và tải lại dữ liệu. Xem [workflow realtime](workflows/realtime.md) và [docs/realtime.md](../realtime.md).

Nguyên tắc chung: **DB là nguồn sự thật**, sự kiện là thông báo. Một sự kiện bị mất hoặc đến muộn không được làm sai trạng thái nghiệp vụ; client/consumer phải có khả năng tải lại dữ liệu từ API/DB. Các job và sự kiện đều cần idempotent theo khóa tự nhiên (job id, `sourceId`, idempotency key, `flowExecutionKey`…).

Cron định kỳ chạy trên `schedule` queue thông qua BullMQ job schedulers (bền trong Redis, không phải timer trong tiến trình): broadcast/recurring, quét auto-reply, expire trial, refresh token, purge, leaderboard, contact scan… Danh sách handler nằm ở `apps/worker/src/schedule/handlers/`.

## Xác thực và phân quyền

| Bề mặt | Cơ chế | Điểm kiểm tra |
| --- | --- | --- |
| Đăng nhập builder | Better Auth (session cookie) | `apps/builder/src/proxy.ts` cho trang; `authMiddleware` cho oRPC; `workspaceActionClient` cho server action. |
| Thành viên workspace | `WorkspaceMember` + permission flags; owner có `superAdmin` | `resolveWorkspaceAccess` (`packages/business/src/workspace-support-access/resolve-access.ts`). |
| Public API | Workspace API token (SHA-256 hash, scopes, `full`/`read_only`) | `workspaceTokenAuthMidddleware` + `requireTokenScope` + idempotency. |
| Channel API | Channel API token | `channelApiTokenAuthMidddleware`. |
| Mobile | Mobile access JWT (`aud` là `<builder>/api`) | `mobileUserAPI` cho `/v1/me/*`. |
| MCP | OAuth 2.1 access token cấp cho MCP client | `@inboxos.io/auth/mcp-resource`, resource metadata tại `/.well-known/oauth-protected-resource`. |
| Realtime | JWT ngắn hạn, purpose-bound, ký bằng `REALTIME_BROADCAST_SECRET` | Gateway kiểm tra chữ ký, audience, purpose, path, hạn và marker thu hồi. |
| Inbound webhook | Token URL `iwh_...` (không có chữ ký; chính URL là credential) | Cache Redis 10 giây + request log; rate limit theo IP/webhook. |
| Webhook kênh | Chữ ký/verify token của từng provider | Integration handler sở hữu việc xác minh; route builder chỉ chọn credential/tenant. |

Một số nguyên tắc bảo mật và vận hành:

- Không import `db` trong app/integration; mọi truy cập qua service/repository có `workspaceId` — đây cũng là ranh giới cô lập dữ liệu (ADR 0003).
- Workspace API token chỉ lưu hash; plaintext hiển thị một lần. Scope `null` là unrestricted; scope cụ thể là allowlist đóng băng tại lúc tạo.
- Request từ owner đã bị chặn, workspace đang chờ xoá hoặc owner hết trial được kiểm tra ở từng cổng (xem invariant 14); worker cũng dùng `withBlockedOwnerGuard`.
- `PUBLIC_ROUTES` là allowlist theo segment, không phải `startsWith` thô; thêm route công khai phải cập nhật danh sách và test đi kèm.
- Token, `.env` và khóa riêng tư không được commit; log không ghi token/URL inbound webhook. Xem [SECURITY.md](../../SECURITY.md).

## Kênh và tích hợp

`ChannelType` định nghĩa trong `packages/utils/src/channel.ts`: `omnichannel`, `webchat`, `messenger`, `whatsapp`, `zalo`, `zalo_personal`, `smtp`, `telegram`, `instagram`, `threads`, `tiktok`, `line`, `api`. Danh sách này cascade vào nhiều map `Record<ChannelType, ...>`; thêm kênh mới phải xử lý mọi chỗ phụ thuộc (invariant 3).

Mỗi package trong `integrations/` cài đặt hợp đồng của `@inboxos.io/sdk` (xác minh webhook, parse tin nhắn, gửi tin, gửi flow step, sự kiện hội thoại…) và được đăng ký ở `packages/channel-registry/src/registry.ts`. Builder dùng chung registry này để nhận webhook và gọi callback; worker dùng để gửi ra. Các thư viện vendor (OpenAI, Google Sheets, Google Ads, Shopify, WooCommerce, Meta…) cũng nằm trong `integrations/` nhưng không phải kênh nhắn tin.

Mỗi kênh có policy riêng về giới hạn nội dung, nút bấm, template, media và capability; policy là nguồn duy nhất cho validate publish và cho worker (ví dụ giới hạn nút trên `send`/`sendCard`). Xem [docs/flows.md](../flows.md) và `packages/flow-config/src/channel-rules/`.

## Triển khai và vận hành

- **Chạy local:** `docker compose` (hoặc `pnpm dev:up`) dựng PostgreSQL, Redis, RustFS, MailHog, Adminer, RedisInsight, zalo-personal-gateway; các app chạy từ source bằng `pnpm dev` (builder `3123`, realtime `1999`, JS executor `3210`). File compose trong repo này chỉ dựng hạ tầng; muốn self-host bằng image dựng sẵn dùng repo `inboxos-docker-compose`.
- **Build/test:** Node.js 24+, pnpm 10.x; `pnpm build`, `pnpm lint`, `pnpm check-types`, `pnpm test` (Turborepo giới hạn concurrency để tránh quá tải RAM). Trước khi ship thay đổi, chạy tối thiểu `pnpm lint` và typecheck của workspace bị ảnh hưởng.
- **Phát hành:** mỗi merge vào `main` là một release: workflow tự bump version, tạo tag `vX.Y.Z`, build image, publish CLI/MCP lên npm và fast-forward `stg`; production pin theo tag `vX.Y.Z`, rollback bằng cách đổi về tag trước. Xem [docs/deploy/release-flow.md](../deploy/release-flow.md).
- **Migration:** không tự động apply. Sinh migration, đọc SQL, backup khi cần và chạy theo quy trình release (worker trước builder trong các thay đổi routing queue; xem [docs/scaling-messaging.md](../scaling-messaging.md)).
- **Quan sát:** log có cấu trúc bằng pino (không dùng `console` — invariant 20); lỗi provider được ghi vào error log/analytics; worker log độ sâu queue; realtime có mã đóng và tín hiệu resync; health check ở `/api/health`.
- **Kill switch và giới hạn:** nhiều tính năng có công tắc môi trường (ví dụ `EXPO_PUSH_ENABLED` cho push, giới hạn rate limit guest, cờ realtime/calling). Khi thêm feature nền, đặt tên biến trong `env` schema của app và mô tả trong docs của feature đó.

## Nguồn và tài liệu liên quan

- [Bản đồ workflow](workflows/README.md) — cách hệ thống xử lý tin nhắn, flow, AI, gửi ra, trigger/webhook, realtime, comment, thương mại.
- [Bộ tài liệu tổng quan](README.md) — cách đọc bộ tài liệu và danh mục tài liệu chuyên sâu.
- [AGENTS.md](../../AGENTS.md) — layout, lệnh, invariant và quy ước cho AI agent.
- [docs/tech-stack.md](../tech-stack.md), [docs/request-workflow.md](../request-workflow.md), [docs/flows.md](../flows.md).
- [docs/scaling-messaging.md](../scaling-messaging.md), [docs/realtime.md](../realtime.md), [docs/adr/0004-messaging-substrate-scaling-path.md](../adr/0004-messaging-substrate-scaling-path.md).
- [docs/tenancy.md](../tenancy.md), [docs/support-access.md](../support-access.md), [docs/developer/workspace-api-tokens.md](../developer/workspace-api-tokens.md), [docs/mcp-oauth.md](../mcp-oauth.md).
- [docs/deploy/release-flow.md](../deploy/release-flow.md).

Mã nguồn chính đọc thêm: [`apps/builder/src/orpc.ts`](../../apps/builder/src/orpc.ts), [`apps/builder/src/routers/public.ts`](../../apps/builder/src/routers/public.ts), [`apps/worker/src/core.ts`](../../apps/worker/src/core.ts), [`packages/worker-config/src/lib/connection.ts`](../../packages/worker-config/src/lib/connection.ts), [`packages/event-bus/src/index.ts`](../../packages/event-bus/src/index.ts), [`packages/business/src/platform/realtime-stream-publisher.ts`](../../packages/business/src/platform/realtime-stream-publisher.ts).
