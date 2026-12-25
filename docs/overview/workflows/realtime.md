# Realtime: đẩy sự kiện tới tab builder và khách webchat

Trang này mô tả đường đi của một sự kiện realtime trong InboxOS: service nghiệp vụ ghi vào Redis Streams, gateway `apps/realtime` xác thực kết nối, replay phần bị lỡ rồi đẩy qua WebSocket tới tab builder hoặc khung chat nhúng của khách. Phần sinh ra sự kiện (tin nhắn, flow, AI, cuộc gọi) chỉ được nêu ở điểm phát; chi tiết thuộc [Tiếp nhận tin nhắn](inbound-messages.md), [Gửi ra và chiến dịch](outbound-campaigns.md) và [Thực thi flow](flow-runtime.md).

## Tóm tắt

- **Một đường ống chung.** Producer (builder hoặc worker) ghi bản ghi vào Redis Stream `rt:{shard}`; `apps/realtime` đọc stream, lọc rồi gửi frame `{batch, seq}` tới socket thành viên (`/rt/workspaces/:workspaceId`) hoặc socket khách (`/rt/guests/:guestConversationId`). Gateway không đọc PostgreSQL; mọi thứ cần cho xác thực nằm trong token và Redis.
- **Bốn loại bản ghi.** `workspace-events` gộp các sự kiện workspace trong khoảng 25 ms; `guest-event` gửi cho một guest conversation; `member-send` gửi riêng cho một thành viên; `member-revoke` đóng socket của thành viên vừa bị thu hồi.
- **Token ngắn hạn, purpose-bound.** Builder mint JWT 60 giây ký bằng `REALTIME_BROADCAST_SECRET`, gắn purpose, `aud` theo workspace hoặc guest, `chatScope` và `iatMs`; gateway kiểm tra trước khi nâng cấp và đối chiếu marker `realtime:revoked:<workspaceId>:<userId>`. Thu hồi khi đang kết nối đi qua bản ghi `member-revoke`: đóng bằng 4001 nếu thành viên bị xoá, 4004 nếu chỉ cần xác thực lại.
- **Replay best-effort.** Mỗi stream giữ khoảng 5 phút và khoảng 10.000 entry. Client reconnect kèm `lastSeq`; nếu cửa sổ replay đã mất, quá lớn hoặc có gap, gateway đóng bằng 4002 và client phải refetch dữ liệu chuẩn — replay không phải nguồn sự thật.
- **Một socket mỗi tab.** `WorkspaceRealtimeProvider` giữ đúng một socket workspace cho mỗi tab; feature đăng ký qua `useWorkspaceRealtimeEvents` và không tự mở socket. `ChatRealtime` và `WhatsappCallRealtime` là hai subscriber; khách webchat dùng `WebchatRealtime` với socket riêng.
- **Presence.** Gateway báo danh sách thành viên đang kết nối lên builder theo chu kỳ; lease trong Redis (TTL 20 giây, làm mới mỗi 10 giây) là nguồn sự thật duy nhất, không có sweeper hay ghi "offline" vào DB. `onlineSince` chỉ là metadata báo cáo.
- **Vận hành.** Relay là một đơn vị gồm publisher, consumer và builder mint token; phải deploy và rollback cả ba cùng nhau; `/ws` phải được reverse proxy trỏ về realtime.

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Producer: business | Validate envelope, gộp sự kiện workspace ~25 ms, ghi stream; phát guest, member-send và revoke | `packages/business/src/platform/realtime-broadcast.ts`, `packages/business/src/platform/realtime-stream-publisher.ts` |
| Redis Streams `rt:{shard}` | Kênh vận chuyển và lưu trữ tạm (~5 phút, ~10.000 entry); marker thu hồi `realtime:revoked:<workspaceId>:<userId>` | `packages/realtime-protocol/src/stream.ts`, `packages/business/src/platform/realtime-stream-publisher.ts` |
| Gateway `apps/realtime` | uWebSockets.js; xác thực upgrade, replay, lọc theo route và `chatScope`, delivery, giới hạn kết nối, presence reporter | `apps/realtime/src/gateway.ts`, `apps/realtime/src/gateway-workspace-socket.ts`, `apps/realtime/src/gateway-guest-socket.ts`, `apps/realtime/src/delivery.ts` |
| Stream reader và replay | XREAD các shard đang có socket, parse và validate record, ring đệm 512 entry, phát hiện gap và record lỗi | `apps/realtime/src/stream-reader.ts`, `apps/realtime/src/replay.ts` |
| Protocol | Hợp đồng dây: record, envelope, schema sự kiện, JWT, close code, frame reader, `RealtimeSocket` | `packages/realtime-protocol/src/stream.ts`, `packages/realtime-protocol/src/auth.ts`, `packages/realtime-protocol/src/schemas.ts`, `packages/realtime-protocol/src/frame-reader.ts`, `packages/realtime-protocol/src/realtime-socket.ts` |
| Builder: workspace realtime | `WorkspaceRealtimeProvider`, `useWorkspaceRealtimeEvents`, `useRealtimeSocket`, validate event bằng schema, mint token qua authenticated API | `apps/builder/src/features/realtime/workspace-realtime-provider.tsx`, `apps/builder/src/features/realtime/use-workspace-realtime-events.ts`, `apps/builder/src/features/realtime/use-realtime-socket.ts`, `apps/builder/src/features/realtime/realtime-event-validation.ts`, `apps/builder/src/features/realtime/api/private.ts`, `apps/builder/src/features/realtime/api/public.ts` |
| Builder: subscriber của feature | `ChatRealtime` và `WhatsappCallRealtime` đăng ký handler trên socket dùng chung | `apps/builder/src/features/chat/chat-realtime.tsx`, `apps/builder/src/features/integration-whatsapp/calling/voip/whatsapp-call-realtime.tsx` |
| Builder: khách webchat | `WebchatRealtime` mở socket khách; route mint token khách kiểm tra webchat access token, origin, webchat và workspace | `apps/builder/src/features/integration-webchat/webchat-realtime.tsx`, `apps/builder/src/app/api/guest/realtime-token/route.ts` |
| Builder: presence | Nhận báo cáo của gateway, gọi `workspacePresenceService.heartbeatMany` | `apps/builder/src/app/api/workspace-presence/report/route.ts`, `packages/business/src/workspace-presence/service.ts`, `packages/redis/src/presence-store.ts` |
| Producer: worker và webchat | Điểm phát sự kiện tin nhắn, cuộc gọi và guest; job retry thu hồi thành viên | `apps/worker/src/integration/handlers/received-message.ts`, `apps/worker/src/chat/handlers/send-message.ts`, `apps/worker/src/chat/handlers/send-flow-step.ts`, `apps/worker/src/integration/handlers/whatsapp-voip-signaling.ts`, `apps/worker/src/integration/handlers/shared/whatsapp-call-finalize.ts`, `apps/worker/src/default/handlers/retry-realtime-member-revoke.ts`, `integrations/webchat/src/handlers/message.ts`, `integrations/webchat/src/handlers/conversation.ts` |
| Producer: trạng thái nghiệp vụ | Gán/cập nhật hội thoại, gửi tin, pipeline, thread-control, thành viên và team | `packages/business/src/conversation/service.ts`, `packages/business/src/message/create-outgoing.ts`, `packages/business/src/pipeline/mutation-engine.ts`, `packages/business/src/thread-control/service.ts`, `packages/business/src/workspace-member/service.ts`, `packages/business/src/enterprise/inbox-team/service.ts` |
| Mount và gate | Layout workspace mount `WorkspaceRealtimeShell`; gate realtime/calling tính phía server | `apps/builder/src/components/workspace-realtime-shell.tsx`, `apps/builder/src/lib/workspace/resolve-workspace-realtime-gates.ts`, `apps/builder/src/app/space/[workspaceId]/layout.tsx` |

## Luồng chính

Một sự kiện đi qua bốn chặng: producer ghi stream, gateway đọc và lọc, client xác thực frame rồi dispatch cho subscriber. Xác thực kết nối và replay diễn ra trước khi socket nhận live fan-out; presence là một luồng phụ chạy song song theo trạng thái kết nối.

### 1. Từ producer tới socket

```mermaid
sequenceDiagram
  autonumber
  participant P as Producer builder/worker
  participant B as realtime-broadcast
  participant R as Redis
  participant G as apps/realtime
  participant S as WorkspaceRealtimeProvider
  participant W as WebchatRealtime
  P->>B: queueWorkspaceRealtimeEvent hoặc publishWorkspaceRealtimeEvent
  B->>B: validate envelope, gộp 25 ms theo workspace
  B->>R: XADD rt:{shard} workspace-events, XTRIM
  P->>B: publishGuestRealtimeEvent hoặc publishWorkspaceMemberRealtimeEvent
  B->>R: XADD rt:{shard} guest-event hoặc member-send
  P->>B: revokeWorkspaceMemberRealtimeConnections
  B->>R: SET realtime:revoked:ws:user và XADD member-revoke
  R-->>G: XREAD BLOCK shard đang active
  G->>G: parse, lọc workspace, route, chatScope
  alt workspace-events
    G-->>S: frame batch và seq qua topic ws:id:all hoặc gửi trực tiếp
  else member-send
    G-->>S: frame batch và seq, chỉ socket của userId
  else guest-event
    G-->>W: frame batch và seq qua topic guest:workspaceId:guestConversationId
  else member-revoke
    G-->>S: close 4001 deleted hoặc 4004 reauth
  end
```

1. **Chọn hàm phát.** Sự kiện workspace đi qua `queueWorkspaceRealtimeEvent` (best-effort, lỗi append chỉ được log) hoặc `publishWorkspaceRealtimeEvent` (trả promise, reject khi append lỗi); `queueMessageCreatedEvent` là wrapper cho `messageCreated`. Sự kiện khách đi qua `publishGuestRealtimeEvent`; sự kiện gửi riêng một thành viên đi qua `publishWorkspaceMemberRealtimeEvent`; thu hồi đi qua `revokeWorkspaceMemberRealtimeConnections`. Envelope được validate bằng schema protocol trước khi vào stream.
2. **Gộp sự kiện workspace.** Sự kiện của cùng một workspace được gom trong ~25 ms (`WORKSPACE_REALTIME_COALESCE_MS`), tối đa 64 sự kiện và 256 KB mỗi batch. `conversationAssigned`, `whatsappCallClaimedElsewhere`, `whatsappCallPermissionUpdated` và `whatsappCallTransportEnded` được flush ngay; batch đầy hoặc vượt ngưỡng cũng flush sớm rồi mở batch mới. Append của cùng workspace được nối tiếp để giữ thứ tự, tối đa 8 append đang chờ; vượt ngưỡng thì lệnh phát bị từ chối. Promise trả về chỉ resolve sau khi Redis nhận append.
3. **Ghi Redis Stream.** `publishSerializedRealtimeStreamRecord` chạy `MULTI` gồm `XADD MAXLEN ~ 10_000` và `XTRIM MINID ~ now − 5 phút`; lỗi trim chỉ được log. Lệnh Redis có timeout 2 giây, không xếp hàng offline và thử tối đa 3 lần với backoff tuyến tính 100 ms (không thử lại khi timeout). Các lệnh phát trực tiếp (guest, member-send, revoke) reject khi thất bại; `publishGuestRealtimeEvent` trong handler webchat vì vậy được gọi kiểu fire-and-forget và chỉ log lỗi.
4. **Gateway đọc stream.** `StreamReader` chỉ XREAD những shard đang có ít nhất một socket (tối đa 256 shard, shard = băm `workspaceId`). Mỗi vòng `XREAD BLOCK 1000 COUNT 200`; khi shard được kích hoạt, nó ghi nhớ stream id mới nhất rồi giữ một ring 512 entry gần nhất để bù khoảng hở giữa activation và vòng đọc đầu tiên. Shard được giải phóng sau 30 giây không còn socket. Record hỏng khiến gateway resync workspace liên quan (hoặc cả shard nếu không xác định được workspace); lỗi reader làm `/ready` trả 503 và khi reader phục hồi thì mọi workspace đang kết nối đều được resync. Mỗi replica gateway đọc độc lập các shard có socket cục bộ; stream không dùng consumer group.
5. **Lọc và giao.** Với `workspace-events`, socket có `chatScope: "all"` nhận qua topic `ws:<workspaceId>:all`; socket `chatScope: "assigned"` nhận trực tiếp từng event workspace không có `route` hoặc có `route` khớp `assignedUserIds`/`assignedTeamIds`; `chatScope: "none"` không nhận event workspace. `member-send` chỉ gửi cho socket của đúng `userId`; `guest-event` phát qua topic `guest:<workspaceId>:<guestConversationId>`; `member-revoke` đóng mọi socket của user có `iatMs` nhỏ hơn `revokedAtMs`. Frame là JSON `{batch, seq}`, được nén khi vượt 1 KB; socket có `maxBackpressure` 512 KB, gửi lỗi hoặc vượt backpressure đóng bằng 4002 để client resync.
6. **Client xử lý frame.** `RealtimeFrameReader` của protocol bỏ heartbeat `{hb:1}`, validate batch envelope và chỉ chấp nhận `seq` lớn hơn cursor hiện tại. `WorkspaceRealtimeProvider` bỏ qua event không có subscriber, validate từng event bằng schema nếu có trong `REALTIME_EVENT_SCHEMAS`, rồi gọi handler đã đăng ký. Sai schema hoặc frame hỏng được log có giới hạn tần suất và kích hoạt resync (tối đa một lần mỗi 2 giây).

**Điểm phát chính.** Tin nhắn vào và cập nhật/xoá bình luận phát từ `apps/worker/src/integration/handlers/received-message.ts`; gửi tin phát từ `packages/business/src/message/create-outgoing.ts`, `apps/worker/src/chat/handlers/send-message.ts` và `apps/worker/src/chat/handlers/send-flow-step.ts`; cuộc gọi phát cả event workspace lẫn `member-send` từ `apps/worker/src/integration/handlers/whatsapp-call.ts`, `apps/worker/src/integration/handlers/whatsapp-voip-signaling.ts`, `apps/worker/src/integration/handlers/shared/whatsapp-call-finalize.ts`, `apps/worker/src/chat/handlers/whatsapp-call-permission-grant.ts` và `apps/builder/src/features/integration-whatsapp/calling/actions/answer-voip-call.action.ts`. `pipelineItemChanged` đến từ `packages/business/src/pipeline/mutation-engine.ts` và `packages/business/src/pipeline/currency-refresh.ts`; `contactInboxThreadControlUpdated` từ `packages/business/src/thread-control/service.ts`; `conversationAssigned`/`conversationUpdated` từ `packages/business/src/conversation/service.ts`. Webchat phát `guest-event` từ `integrations/webchat/src/handlers/message.ts` và `integrations/webchat/src/handlers/conversation.ts`, còn tin khách nhắn vào phát `messageCreated` cho workspace từ `apps/builder/src/features/messages/actions/create-webchat-message.action.ts`. Nghiệp vụ sinh ra các sự kiện này thuộc [Tiếp nhận tin nhắn](inbound-messages.md), [Gửi ra và chiến dịch](outbound-campaigns.md), [Thực thi flow](flow-runtime.md) và [docs/whatsapp-calling-voip.md](../../whatsapp-calling-voip.md).

### 2. Xác thực kết nối và replay

```mermaid
sequenceDiagram
  autonumber
  actor Tab as Tab builder
  participant BA as Builder token API
  actor Guest as Webchat widget
  participant GA as Builder guest token API
  participant GW as apps/realtime
  participant R as Redis
  rect rgb(235, 242, 255)
    Note over Tab,R: Thành viên workspace
    Tab->>BA: GET /workspaces/:id/realtime/connect-token
    BA->>BA: resolve chatScope, teamIds, issuedAtMs
    BA-->>Tab: JWT 60 giây, purpose member-connect
    Tab->>GW: WS /rt/workspaces/:id?token=...&lastSeq=...
    GW->>GW: verify chữ ký, aud, purpose, hạn, claims
    GW->>R: GET realtime:revoked:workspaceId:userId
    alt token hợp lệ và chưa bị thu hồi
      GW->>R: XRANGE replay sau lastSeq
      GW-->>Tab: frame replay, gap-fill, cursor seq
      Note over GW: sau đó là live fan-out
    else token sai, hết hạn hoặc đã bị thu hồi
      GW-->>Tab: HTTP 401, không nâng cấp
    end
  end
  rect rgb(240, 250, 235)
    Note over Guest,R: Khách webchat
    Guest->>GA: POST /api/guest/realtime-token kèm Bearer webchat access token
    GA->>GA: verify access token, origin, webchat, workspace
    GA-->>Guest: JWT 60 giây, purpose guest-connect
    Guest->>GW: WS /rt/guests/:guestConversationId?token=...&lastSeq=...
    GW->>GW: verify aud guest:id, purpose, hạn
    GW->>R: XRANGE replay sau lastSeq
    GW-->>Guest: frame replay, gap-fill, cursor seq
  end
```

1. **Mint token thành viên.** Mỗi lần (re)connect, provider gọi authenticated API `mintWorkspaceConnectTokenAuthenticatedAPI` (`GET /workspaces/{workspaceId}/realtime/connect-token`); route phải là GET để vẫn dùng được với workspace trial đã hết hạn. `mintMemberConnectToken` resolve `conversationMemberScope` (superAdmin hoặc không bị giới hạn theo phân công → `chatScope: "all"`; chỉ được xem hội thoại được phân công → `"assigned"` kèm `teamIds`; không có quyền chat → `"none"`), rồi ký JWT HS256 hạn 60 giây với `aud: workspace:<id>`, purpose `member-connect` và các claim `userId`, `chatScope`, `teamIds`, `iatMs`. `issuedAtMs` được lấy trước bước tra cứu thành viên để thay đổi quyền xảy ra sát lúc mint vẫn bị phát hiện qua marker thu hồi. Public API cho mobile (`GET /v1/realtime/connect-token`) mint token cùng loại nhưng đòi member session; workspace API token hoặc MCP token không có danh tính thành viên nên nhận 403.
2. **Mint token khách.** `WebchatRealtime` gọi `POST /api/guest/realtime-token` với Bearer là webchat access token, kèm `guestConversationId`, `webchatId`, `workspaceId` và `parentOrigin`. Route kiểm tra rate limit theo IP/guest, tiền tố guest conversation thuộc workspace, `verifyWebchatAccessToken`, workspace không bị xếp lịch xoá, webchat thuộc workspace và `isAllowedGuestOrigin` (authorized domains hoặc first-party). Sau rate limit theo workspace, route ký JWT hạn 60 giây với `aud: guest:<guestConversationId>`, purpose `guest-connect`, claim `workspaceId` và `guestConversationId`. Token khách không có marker thu hồi; vòng đời ngắn và điều kiện cấp token ở route là ranh giới kiểm soát.
3. **Gateway kiểm tra trước khi nâng cấp.** Thiếu `token` hoặc id trên path trả 401. Gateway verify chữ ký HS256, `aud` khớp đúng id trên path, purpose đúng loại socket và hạn dùng (dung sai đồng hồ 5 giây). Với socket thành viên, gateway đọc marker `realtime:revoked:<workspaceId>:<userId>` và từ chối khi `revokedAt > iatMs` (so sánh strict để không từ chối oan token mint cùng giây với lần thu hồi trước); lỗi Redis khi đọc marker trả 503. Socket khách đi thẳng sang bước capacity. Kết nối vượt giới hạn không bị từ chối ở HTTP mà được nâng cấp rồi đóng ngay bằng 4003 kèm `retryAfter`. Nếu kết nối bị hủy giữa chừng, gateway giải phóng slot và shard đã kích hoạt; nếu replay/upgrade ném lỗi, gateway trả 503.
4. **Replay trước live.** `lastSeq` là tùy chọn; không có thì không replay. Gateway kiểm tra định dạng `\d+-\d+`, đọc entry cũ nhất và mới nhất của stream, rồi đọc tiếp từ sau cursor. Bản ghi lỗi trong quá trình replay được bỏ và ghi nhận; nếu bản ghi liên quan workspace hoặc không xác định được workspace thì lần kết nối đó phải resync. Replay giới hạn 500 entry và khoảng 10.000 entry quét trong shard; vượt ngưỡng cũng là lý do resync thay vì quét mãi. Sau khi nạp replay, gateway kiểm tra lại marker thu hồi rồi mới nâng cấp socket. Khi mở, nó bù các entry trong ring đệm sau `replayCutoff`, phát hiện ring đã hết chỗ hoặc shard bị "taint" bởi record lỗi, gửi frame cursor `{batch: [], seq}` (chỉ socket thành viên) để client luôn có cursor cho lần reconnect sau, rồi mới nhận live fan-out.
5. **Mở socket.** Sau khi replay hợp lệ, socket được đăng ký vào delivery, nhận cursor, tham gia tập thành viên đang kết nối (presence) và được gắn đồng hồ vòng đời kết nối. Nếu replay kết luận phải resync, socket được nâng cấp rồi đóng ngay bằng 4002 kèm lý do thay vì mở với một lỗ hổng sự kiện. Gateway gửi heartbeat `{"hb":1}` mỗi 25 giây qua topic `hb`; client tự đóng bằng 4000 nếu 60 giây không nhận frame nào.
6. **Mint lại khi reconnect.** `RealtimeSocket` gọi `getUrl` cho mỗi lần kết nối, nên mỗi lần reconnect đều mint token mới. Vòng đời kết nối mặc định 30 phút, có jitter ±15% (`REALTIME_CONNECTION_LIFETIME_MS`); khi hết hạn gateway đóng bằng 4004 và client mint token mới rồi kết nối lại với `lastSeq` cũ. Thay đổi team hoặc quyền cũng đóng bằng 4004 để buộc mint lại; thay đổi này không xoá cursor.

### 3. Presence: báo thành viên đang online

```mermaid
sequenceDiagram
  autonumber
  participant S as Socket thành viên
  participant G as Gateway realtime
  participant B as Builder report API
  participant R as Redis presence
  participant DB as PostgreSQL

  S->>G: Mở socket đầu tiên của user trong workspace
  G->>G: addConnectedUser, đánh dấu workspace cần báo cáo
  G->>G: chờ coalesce 1 giây
  G->>B: POST /api/workspace-presence/report?workspaceId=... Bearer purpose presence-report
  B->>B: verify token trước khi đọc JSON, hash userIds, so bodyHash
  B->>R: heartbeatMany, ZADD expiry = now + 20 giây
  R-->>B: newlyLiveMembers
  B->>DB: markOnlineBulk cho newlyLiveMembers, best-effort
  B-->>G: 200 ok
  loop Còn socket đang mở, mỗi 10 giây
    G->>B: sweep báo cáo lại danh sách user đang kết nối
    B->>R: heartbeatMany
  end
  Note over G,R: Đóng socket cuối không gửi báo cáo rỗng, lease tự hết hạn sau 20 giây
```

1. **Ghi nhận kết nối.** Gateway giữ `Map<workspaceId, Set<userId>>` cho các socket thành viên đang mở. Member id được thêm khi socket đầu tiên của user mở trong tiến trình và đánh dấu workspace cần báo cáo; báo cáo được gộp trong 1 giây (`PRESENCE_REPORT_COALESCE_MS`). Nhiều tab của cùng một user chỉ tạo một id. Khi socket cuối đóng, gateway không gửi báo cáo rỗng: lease cũ tự hết hạn theo TTL, nên một lần mất kết nối thoáng qua không làm user thành offline. Socket khách không tham gia presence.
2. **Báo cáo định kỳ.** Mỗi `PRESENCE_REPORT_INTERVAL_MS` (10 giây), gateway sweep các workspace đang kết nối, xếp workspace lâu chưa báo trước, giới hạn 16 báo cáo đồng thời, timeout 5 giây và không retry; báo cáo lỗi chỉ được log vì báo cáo kế tiếp sẽ thay thế. Mỗi báo cáo cắt danh sách còn tối đa 5.000 id, băm SHA-256 sau khi sắp xếp thành `bodyHash`, rồi ký JWT purpose `presence-report` với `aud: workspace:<id>` và `bodyHash`, gửi bằng `Authorization: Bearer` tới builder.
3. **Route ghi lease.** Route `POST /api/workspace-presence/report` xác thực token trước khi đọc JSON: thiếu token, sai chữ ký/aud/purpose hoặc `bodyHash` không khớp đều trả 401; thiếu hoặc sai `workspaceId`/body trả 400. Danh sách nhận được được cắt theo cùng giới hạn rồi băm lại để so với `bodyHash`, nên một token bị lộ không thể phát lại với danh sách khác. Route gọi `workspacePresenceService.heartbeatMany` và luôn trả `200 { ok: true }` sau khi đã xác thực, kể cả khi ghi Redis thất bại.
4. **Redis là nguồn sự thật.** `heartbeatMany` chạy một Lua script: xoá thành viên hết hạn, `ZADD` từng thành viên với score `now + PRESENCE_TTL_MS` (20 giây), đặt TTL cho key và trả về danh sách `newlyLiveMembers` (những người trước đó chưa live). Service chỉ bulk-stamp `WorkspaceMember.onlineSince` cho đúng nhóm mới live đó qua `markOnlineBulk`, best-effort và bỏ qua lỗi; `onlineSince` không bao giờ bị xoá và không dùng để trả lời "thành viên có đang online không". `listOnlineMembers` prune rồi đọc tối đa 200 thành viên; mọi lỗi Redis đều degrade thành `[]` hoặc no-op thay vì ném ra caller.
5. **Dùng cho ring target.** `selectRingTargetsForCall` đọc `listOnlineMembers` trước rồi mới lọc quyền và giới hạn số người được ring, nên chỉ thành viên đang mở tab mới được gọi; khi Redis lỗi, kết quả `[]` đi đúng nhánh "không có ai online". Quy tắc chọn người ring thuộc [docs/whatsapp-calling-voip.md](../../whatsapp-calling-voip.md).

## Nhánh, lỗi và idempotency

### Trạng thái kết nối và mã đóng

Sơ đồ dưới đây mô tả trạng thái của `WorkspaceRealtimeProvider` (socket thành viên); socket khách dùng chung `RealtimeSocket` với các mã 4000, 4002, 4003 và 4004 nhưng không có trạng thái `revoked` riêng.

```mermaid
stateDiagram-v2
  [*] --> connecting
  connecting --> open: handshake thành công
  connecting --> closed: lỗi mạng, HTTP 401/503 hoặc bị đóng trước khi mở
  connecting --> revoked: mint token trả 401/403
  open --> closed: 4000, 4002, 4003 hoặc 4004
  open --> revoked: 4001 thu hồi hoặc workspace bị xoá
  closed --> connecting: mint token mới, backoff rồi thử lại
  revoked --> [*]
  note right of closed
    4000 client tự đóng sau 60 giây không có frame
    4002 resync, xoá cursor và refetch dữ liệu
    4003 chờ retryAfter rồi mới thử lại
    4004 mint token mới, giữ lastSeq
  end note
```

| Mã | Ý nghĩa | Hành vi client |
| --- | --- | --- |
| 4000 | Client không nhận frame quá 60 giây và tự đóng | Kết nối lại bình thường, giữ `lastSeq`. |
| 4001 | Thành viên bị xoá khỏi workspace hoặc workspace bị xoá (`reason: deleted`) | Dừng kết nối; provider chuyển `revoked`. |
| 4002 | Cursor replay không hợp lệ, cửa sổ replay hết hạn hoặc quá lớn, ring hết chỗ, record lỗi, backpressure hoặc gửi lỗi | Reset frame reader, invalidate toàn bộ query cache, tăng `resyncCount` khi socket mở lại, rồi kết nối lại. |
| 4003 | Vượt giới hạn kết nối, gateway đang shutdown hoặc quá tải | Chờ đúng `retryAfter` trong JSON của reason rồi kết nối lại. |
| 4004 | Hết vòng đời kết nối hoặc team/quyền thay đổi (`reason: reauth`) | Mint token mới, kết nối lại và giữ `lastSeq`. |

**Mint token và các mã 401/403.** Provider coi lỗi mint token thành viên với HTTP 401 hoặc 403 là vĩnh viễn (`RealtimeFatalError`): nó dừng reconnect và chuyển trạng thái `revoked`. Các lỗi khác khi mint hoặc khi upgrade WebSocket (mạng, 503, gateway từ chối token cũ) đều đi theo backoff và lần sau mint token mới. Ở route mint token khách, 400/403/404 là lỗi vĩnh viễn; `WebchatRealtime` dừng reconnect và reload trang nếu socket đã từng mở. 429 và 503 được thử lại theo backoff. Gateway không trả 403 cho upgrade; nó chỉ trả 401 (thiếu hoặc sai token, token đã bị thu hồi) và 503 (lỗi Redis khi kiểm tra thu hồi, replay/upgrade lỗi).

**Reconnect phía client.** `RealtimeSocket` dùng backoff ngẫu nhiên theo cấp số nhân: trần `min(30 giây, 500 ms × 2^attempt)`, delay được chọn ngẫu nhiên trong khoảng đó; bộ đếm chỉ reset khi kết nối đã sống ít nhất 10 giây, nên chuỗi kết nối ngắn không làm tăng tốc thử lại. Khi trình duyệt báo `online` hoặc tab quay lại `visible`, `useRealtimeSocket` gọi `reconnectNow()` để thử ngay; lệnh này bỏ qua backoff nhưng vẫn tôn trọng `retryAfter` của 4003. Mỗi lần thử lại đều mint token mới; mã 4001 không bao giờ reconnect.

**Thu hồi khi đang kết nối.** `revokeWorkspaceMemberRealtimeConnections` ghi marker `realtime:revoked:<workspaceId>:<userId>` bằng Lua chỉ tiến thời gian (không lùi) với TTL 65 giây (`REALTIME_TOKEN_TTL_SECONDS + CLOCK_TOLERANCE_SECONDS`), rồi phát bản ghi `member-revoke`. Cả hai thao tác được thử 3 lần với backoff 250 ms; nếu vẫn thất bại, `tryRevoke...` xếp job `retryRealtimeMemberRevoke` vào queue `default` (tối đa 8 lần, backoff exponential 1 giây). Xoá thành viên, xoá tài khoản và thay đổi team gửi `reason: "deleted"` hoặc `"reauth"` tương ứng. Marker sống lâu hơn mọi token còn hạn (60 giây token + 5 giây dung sai), nên token cũ không thể dùng lại sau khi marker biến mất. Gateway kiểm tra marker cả trước lẫn sau replay; bản ghi `member-revoke` chỉ đóng socket có `iatMs < revokedAtMs`, nên một token mới mint sau thu hồi không bị đóng nhầm. Replay bỏ qua bản ghi `member-revoke` vì bước kiểm tra lúc connect đã xử lý trường hợp đó.

**Replay, gap và resync.** Replay đóng bằng 4002 trong các trường hợp: `lastSeq` sai định dạng (`invalid-last-seq`), stream đã trôi quá cursor (`replay-window-expired`), cursor vượt quá entry mới nhất (`replay-cursor-ahead`), quá 500 entry hoặc vượt giới hạn quét (`replay-window-too-large`), có entry hỏng bị bỏ (`replay-entries-dropped`), ring đệm đã đẩy mất entry cần bù (`recent-entries-expired`), shard bị taint bởi record lỗi (`malformed-stream-record`), hoặc gửi lỗi/backpressure (`backpressure-drop`, `send-failed`). Client xử lý 4002 bằng cách reset cursor, invalidate query cache và tăng `resyncCount` khi socket mở lại; `resyncCount` cũng tăng ngay khi một frame hỏng trên socket đang mở (không chờ reconnect) để feature như `ChatRealtime` hoặc `use-resync-call-recovery` tải lại trạng thái phụ thuộc realtime. Nếu một lần reconnect có lịch sử đã mở socket nhưng không còn cursor, provider cũng đánh dấu resync sau khi mở lại, vì gateway không thể biết client đã lỡ gì. Realtime không đảm bảo bền: khi có gap, dữ liệu chuẩn phải lấy lại từ query/API thường; ví dụ `pipelineItemChanged` chỉ mang id và client tự refetch.

**Thứ tự, trùng lặp và tương thích.** `seq` là stream id do Redis cấp; frame reader chỉ chấp nhận `seq` lớn hơn cursor hiện tại nên frame trùng hoặc đến muộn bị bỏ. Append của cùng workspace được nối tiếp trong một producer, còn giữa nhiều producer thì thứ tự là thứ tự Redis nhận lệnh. Realtime là best-effort, không exactly-once: sau reconnect và resync, handler phải chịu được event lặp lại và phải lấy trạng thái cuối từ API thay vì tin một sự kiện đơn lẻ. Event lạ hoặc event không có subscriber bị bỏ qua ở client, giữ tương thích khi builder và worker deploy lệch phiên bản; event sai schema bị drop và kích hoạt resync có throttle. Ở phía gateway, record `workspace-events` validate từng event và bỏ event lạ trong batch, rồi đánh dấu taint để resync workspace. `EVENT_DELIVERY` phân loại event: loại conversation-scoped bắt buộc có `route`, loại targeted-only chỉ được gửi qua `member-send`, và guest chỉ nhận nhóm `message*` cùng `typing`. `route` được chụp tại thời điểm phát; `conversationAssigned` gộp cả người/team cũ lẫn mới để cả hai phía đều thấy thay đổi.

**Giới hạn kết nối và backpressure.** Giới hạn mặc định: 10.000 kết nối toàn gateway, 500 kết nối thành viên mỗi workspace, 8.000 kết nối khách toàn gateway, 1.000 kết nối khách mỗi workspace và 5 kết nối cho mỗi guest conversation. Khi vượt giới hạn, gateway vẫn nâng cấp rồi đóng bằng 4003 với `{"retryAfter": ms}` (ngẫu nhiên 1–5 giây); client chờ đúng giá trị này và không cho sự kiện `online`/`visibilitychange` bỏ qua backoff đó. Khi shutdown, gateway chờ hết `REALTIME_SHUTDOWN_DRAIN_MS` rồi đóng mọi socket bằng 4003 kèm `retryAfter` để các tab reconnect rải đều. Socket gửi chậm vượt backpressure 512 KB bị đóng bằng 4002 (`backpressure-drop`; cấu hình `closeOnBackpressureLimit` của uWebSockets.js cũng đóng kết nối) để client resync. Socket quá vòng đời 30 phút bị đóng bằng 4004.

**Presence không phải authorization.** Presence báo "ai đang mở tab"; quyền thành viên được kiểm tra ở token và marker thu hồi, không bao giờ dựa vào presence. Một thành viên bị thu hồi giữa phiên được xử lý bằng bản ghi `member-revoke` và marker lúc connect; reporter presence không re-implement kiểm tra membership. Redis lỗi làm `listOnlineMembers` trả `[]` (coi như không ai online) và báo cáo ghi lease thành no-op, nhưng không ảnh hưởng việc giao sự kiện.

## Dữ liệu và trạng thái

### Redis và stream

| Khóa | Nội dung | Vòng đời và giới hạn |
| --- | --- | --- |
| `rt:{shard}` | Redis Stream; mỗi entry có field `record` chứa JSON của một `RealtimeStreamRecord`; shard = băm `workspaceId` mod 256 | `XADD MAXLEN ~ 10_000` và `XTRIM MINID ~ now − 5 phút`; hash tag `{}` giữ shard trên một hash slot của Redis Cluster |
| `realtime:revoked:<workspaceId>:<userId>` | Thời điểm thu hồi tính bằng ms; ghi bằng Lua chỉ tiến, không lùi | TTL 65 giây (`REALTIME_TOKEN_TTL_SECONDS` 60 + `CLOCK_TOLERANCE_SECONDS` 5) |
| `workspace:presence:<workspaceId>` | ZSET thành viên → thời điểm hết hạn (ms) | TTL 20 giây (`PRESENCE_TTL_MS`), được làm mới mỗi 10 giây; prune khi ghi và đọc; đọc tối đa 200 thành viên |

Ngoài Redis, mỗi shard đang active giữ ring 512 entry gần nhất trong bộ nhớ tiến trình gateway để bù gap lúc mở socket.

### Bản ghi stream

| `kind` | Trường chính | Đường giao |
| --- | --- | --- |
| `workspace-events` | `events[]` (≥1 envelope), `workspaceId` | Topic `ws:<workspaceId>:all` cho `chatScope: "all"`; gửi trực tiếp cho `chatScope: "assigned"` khi event không có route hoặc route khớp |
| `guest-event` | `event`, `guestConversationId`, `workspaceId` | Topic `guest:<workspaceId>:<guestConversationId>` |
| `member-send` | `event`, `userId`, `workspaceId` | Chỉ socket của `userId`, không lọc route |
| `member-revoke` | `reason` (`deleted` hoặc `reauth`), `revokedAtMs`, `userId`, `workspaceId` | Đóng socket của `userId` có `iatMs < revokedAtMs`: 4001 hoặc 4004 |

Envelope có dạng `{eventType, data, route?}`; `route` gồm `assignedUserIds`, `assignedTeamIds` và `inboxId` tùy chọn. `member-send` có thể mang event targeted-only như `whatsappCallTransportIncoming`, `whatsappCallOutboundAnswer`, `whatsappCallOutboundStatus`; các event còn lại đi theo workspace hoặc guest.

### Frame và trạng thái client

| Frame | Hình dạng | Ý nghĩa |
| --- | --- | --- |
| Batch | `{ "batch": [envelope, ...], "seq": "<stream-id>" }` | Các sự kiện có cùng stream id; `seq` là cursor replay |
| Cursor rỗng | `{ "batch": [], "seq": "<stream-id>" }` | Socket thành viên nhận sau replay/gap-fill để luôn có cursor cho lần reconnect sau, kể cả khi không có sự kiện nào được replay |
| Heartbeat | `{ "hb": 1 }` | Gateway gửi mỗi 25 giây; client bỏ qua và dùng để reset đồng hồ 60 giây |
| Close | Mã 4000–4004 kèm reason; 4003 có JSON `{"retryAfter": ms}` | Điều khiển reconnect và resync |

Client không gửi thông điệp ứng dụng sau khi kết nối: phạm vi nhận được quyết định bởi path, token (`chatScope`, `userId`, `guestConversationId`) và bộ lọc route phía gateway; mọi lọc theo `eventType` nằm ở phía subscriber. Trạng thái phía builder gồm `status` (`connecting`, `open`, `closed`, `revoked`), `reconnectCount`, `resyncCount` và cursor nội bộ của frame reader; `resyncCount` tăng khi frame hỏng hoặc sau khi mở lại socket cần resync. `WorkspaceRealtimeProvider` gọi `queryClient.invalidateQueries()` mỗi lần resync; `useWorkspaceRealtimeEvents` chỉ đăng ký lại khi **tập** tên event thay đổi, còn handler mới nhất luôn được đọc qua ref nên đổi closure không tạo subscription mới. `WebchatRealtime` dùng frame reader với `realtimeGuestBatchEnvelopeSchema`, xử lý `messageCreated` và `typing`; lịch sử chuẩn của widget nằm ở `/api/guest/messages`.

### Trạng thái presence

- **Nguồn sự thật:** ZSET `workspace:presence:<workspaceId>` trong Redis; không có bảng, cột hay job nào đánh dấu offline.
- **Báo cáo:** tập `userId` đang kết nối của gateway (không phải mọi membership); `newlyLiveMembers` của Lua script quyết định ai được stamp `WorkspaceMember.onlineSince`.
- **Metadata:** `onlineSince` là mốc monotonic của lần chuyển offline → online gần nhất, chỉ được ghi khi báo cáo phát hiện thành viên mới live, không bao giờ xoá, và không phải tín hiệu "đang online".
- **Giới hạn:** tối đa 5.000 id mỗi báo cáo, đọc tối đa 200 thành viên mỗi lần; gateway gộp báo cáo 1 giây, sweep 10 giây, TTL 20 giây.

## Ghi chú vận hành

### Biến môi trường

| Biến | Nơi dùng | Ý nghĩa |
| --- | --- | --- |
| `REALTIME_BROADCAST_SECRET` | builder, gateway | Bắt buộc, tối thiểu 32 ký tự; ký và xác thực JWT realtime (member, guest, presence-report). Phải giống nhau giữa builder và realtime, nếu không mọi kết nối bị 401 hoặc báo cáo presence bị từ chối. |
| `NEXT_PUBLIC_BUILDER_URL` | builder, gateway | URL công khai mặc định của builder; cơ sở để suy ra `publicRealtimeUrl` dạng `<base>/ws/` (custom domain của tenant thay base khi có) và là đích gateway POST báo cáo presence. |
| `REDIS_REALTIME_URL` | builder, worker, gateway | Redis riêng cho stream realtime và marker thu hồi; fallback về `REDIS_URL`. Phải đặt giống nhau ở cả ba phía; đặt lệch làm stream tách đôi. Chuyển sang Redis khác sẽ mất tối đa 5 phút replay và các marker thu hồi đang hiệu lực. |
| `REALTIME_HOST` | gateway | Địa chỉ bind, mặc định `0.0.0.0`. Dùng biến này, không dùng `HOSTNAME` vì Docker sở hữu biến đó. |
| `PORT` | gateway | Cổng lắng nghe, mặc định 1999. |
| `REALTIME_CONNECTION_LIFETIME_MS` | gateway | Vòng đời tối đa của một kết nối trước khi buộc 4004, mặc định 1.800.000 ms (30 phút), tối thiểu 60.000 ms; jitter ±15%. |
| `REALTIME_MAX_CONNECTIONS` | gateway | Tổng số kết nối đồng thời, mặc định 10.000. |
| `REALTIME_MAX_CONNECTIONS_PER_WORKSPACE` | gateway | Socket thành viên mỗi workspace, mặc định 500. |
| `REALTIME_MAX_GUEST_CONNECTIONS` | gateway | Tổng socket khách, mặc định 8.000. |
| `REALTIME_MAX_GUEST_CONNECTIONS_PER_WORKSPACE` | gateway | Socket khách mỗi workspace, mặc định 1.000. |
| `REALTIME_MAX_CONNECTIONS_PER_GUEST` | gateway | Socket cho một guest conversation, mặc định 5. |
| `REALTIME_SHUTDOWN_DRAIN_MS` | gateway | Thời gian chờ trước khi đóng mọi socket bằng 4003 lúc shutdown, mặc định 5.000 ms. |
| `REALTIME_PROXY_URL` | builder (dev) | Đích rewrite `/ws/:path*` khi chạy development, mặc định `http://localhost:1999`; production dùng reverse proxy. |

Tham số presence (`PRESENCE_TTL_MS` 20 giây, `PRESENCE_REPORT_INTERVAL_MS` 10 giây, giới hạn 5.000 id, coalesce 1 giây) nằm chung trong `@inboxos.io/realtime-protocol/presence` để hai phía không lệch nhau; import-time guard chặn cấu hình có `interval × 2 > TTL`.

### Reverse proxy và chạy local

- **Production:** reverse proxy (nginx, ALB, Caddy, Cloudflare…) phải chuyển `/ws/*` tới gateway realtime và bỏ tiền tố `/ws` (ví dụ `/ws/rt/workspaces/<id>` → `/rt/workspaces/<id>`), đồng thời hỗ trợ WebSocket upgrade. Client ghép `publicRealtimeUrl` (`<base>/ws/`) với `rt/workspaces/...` hoặc `rt/guests/...`, nên sai mapping prefix là mất kết nối toàn bộ.
- **Header tin cậy:** proxy phải tự ghi đè `Forwarded` và `X-Forwarded-Host` theo kết nối đến, không chuyển tiếp nguyên giá trị client gửi. Các helper `getPublicHostFromRequest`/`getPublicUrlFromRequest` và kiểm tra same-site tin các header này; an toàn chỉ đúng khi proxy là bên duy nhất đặt được chúng. Xem [docs/realtime.md](../../realtime.md) phần deployment.
- **Local dev:** copy `.env.example` → `.env`, đặt `NEXT_PUBLIC_BUILDER_URL=http://localhost:3123`, `REALTIME_BROADCAST_SECRET` (≥32 ký tự), `REALTIME_HOST=0.0.0.0`, `REDIS_URL=redis://localhost:6379`; chạy hạ tầng và builder theo [AGENTS.md](../../../AGENTS.md), rồi `pnpm --filter realtime dev`. Ở development, builder tự rewrite `/ws/:path*` sang `REALTIME_PROXY_URL`; production không dùng rewrite này.

### Release gate và rollback

Relay là một đơn vị triển khai gồm ba phần: publisher ghi record vào `rt:{shard}`, gateway đọc record và giao tới socket, builder mint token member với `iatMs` và `chatScope`. Không deploy hoặc merge một phần: chỉ deploy publisher mà thiếu consumer thì realtime im lặng ngừng giao; chỉ deploy consumer hoặc builder lệch token thì kết nối bị từ chối. Deploy builder, worker và realtime cùng nhau, và rollback phải khôi phục cả đơn vị chứ không phải một service. Quy trình phát hành image và tag nằm ở [docs/deploy/release-flow.md](../../deploy/release-flow.md); quy tắc gate đầy đủ ở [docs/realtime.md](../../realtime.md).

### Quan sát, sức khoẻ và giới hạn

- **Health:** gateway trả `GET /health` → `ok` khi tiến trình còn sống, và `GET /ready` → `ready`, hoặc `503 not ready` khi stream reader chưa sẵn sàng/đang kết nối lại Redis. Dùng `/ready` cho readiness probe.
- **Log:** gateway log metric theo cửa sổ 10 giây (`realtime_server_metric`) gồm số kết nối, shard active, số lệnh gửi, byte, drop, record lỗi, token bị từ chối, số lần đóng do quá tải và upgrade. Cảnh báo token bị từ chối được gộp tối đa một lần mỗi 10 giây kèm số lượng bị chặn; cảnh báo phía client (frame lỗi, schema lỗi, listener ném lỗi) được giới hạn 5 lần mỗi 60 giây cho mỗi lý do/eventType.
- **Không đọc DB:** gateway chỉ nói chuyện với Redis và builder (presence report); nó không thay thế API đọc dữ liệu. Replay chỉ là best-effort trong cửa sổ 5 phút/10.000 entry, nên mọi màn hình phải coi sự kiện realtime là tín hiệu cập nhật và tải lại dữ liệu chuẩn khi resync hoặc khi mở trang.
- **Shutdown:** tín hiệu SIGINT/SIGTERM dừng nhận kết nối mới, chờ drain, đóng mọi socket bằng 4003 kèm `retryAfter`, đóng uWebSockets, dừng stream reader và ngắt Redis; tiến trình tự thoát cứng sau 10 giây nếu chưa dừng xong.
- **Giới hạn khách:** ngoài 5 socket mỗi guest conversation, route mint token khách có rate limit theo IP/guest và bucket 100 lượt theo workspace để chịu được làn sóng reconnect khi gateway khởi động lại; vượt hạn mức trả 429 với `Retry-After`.

## Nguồn và tài liệu liên quan

**Tài liệu chuyên sâu**

- [docs/realtime.md](../../realtime.md) — release gate của relay, xác thực và token, replay/retention, bảng close code, presence lease, yêu cầu header của reverse proxy.
- [docs/websocket.md](../../websocket.md) — mô tả ngắn relay, coalescing 25 ms và ngữ nghĩa `member-revoke` không gộp.
- [docs/scaling-messaging.md](../../scaling-messaging.md) — vai trò `REDIS_REALTIME_URL`, topology Redis và công thức retention.
- [docs/deploy/release-flow.md](../../deploy/release-flow.md) — quy trình phát hành, promote và rollback image.
- [docs/whatsapp-calling-voip.md](../../whatsapp-calling-voip.md) — ring target dùng `listOnlineMembers` và quy tắc eligibility.
- [Kiến trúc hệ thống](../architecture.md) — bản đồ app, tầng dữ liệu, Redis và luồng sự kiện.

**Workflow liên quan**

- [Bản đồ workflow](README.md) — danh mục và sơ đồ tổng hợp.
- [Tiếp nhận tin nhắn](inbound-messages.md) — nguồn của `messageCreated`, cập nhật/xoá tin và bình luận.
- [Gửi ra và chiến dịch](outbound-campaigns.md) — nguồn của `messageCreated`, `messageFailed`, `messageIdAssigned` khi gửi tin.
- [Thực thi flow](flow-runtime.md) — điểm phát sự kiện từ flow step, gồm cả tin gửi cho khách webchat.

**Mã nguồn chính**

- Gateway: [gateway.ts](../../../apps/realtime/src/gateway.ts), [gateway-config.ts](../../../apps/realtime/src/gateway-config.ts), [gateway-workspace-socket.ts](../../../apps/realtime/src/gateway-workspace-socket.ts), [gateway-guest-socket.ts](../../../apps/realtime/src/gateway-guest-socket.ts), [gateway-shared.ts](../../../apps/realtime/src/gateway-shared.ts), [delivery.ts](../../../apps/realtime/src/delivery.ts), [stream-reader.ts](../../../apps/realtime/src/stream-reader.ts), [replay.ts](../../../apps/realtime/src/replay.ts), [main.ts](../../../apps/realtime/src/main.ts), [shutdown.ts](../../../apps/realtime/src/shutdown.ts).
- Presence và vận hành gateway: [presence-reporter.ts](../../../apps/realtime/src/lib/presence-reporter.ts), [presence-report.ts](../../../apps/realtime/src/lib/presence-report.ts), [realtime-metrics.ts](../../../apps/realtime/src/lib/realtime-metrics.ts), [socket-end.ts](../../../apps/realtime/src/lib/socket-end.ts), [presence-store.ts](../../../packages/redis/src/presence-store.ts).
- Protocol: [stream.ts](../../../packages/realtime-protocol/src/stream.ts), [auth.ts](../../../packages/realtime-protocol/src/auth.ts), [schemas.ts](../../../packages/realtime-protocol/src/schemas.ts), [frame-reader.ts](../../../packages/realtime-protocol/src/frame-reader.ts), [realtime-socket.ts](../../../packages/realtime-protocol/src/realtime-socket.ts), [presence.ts](../../../packages/realtime-protocol/src/presence.ts).
- Producer và business: [realtime-broadcast.ts](../../../packages/business/src/platform/realtime-broadcast.ts), [realtime-stream-publisher.ts](../../../packages/business/src/platform/realtime-stream-publisher.ts), [workspace-presence/service.ts](../../../packages/business/src/workspace-presence/service.ts), [platform/settings.ts](../../../packages/business/src/platform/settings.ts), [platform/derive-urls.ts](../../../packages/business/src/platform/derive-urls.ts).
- Builder: [workspace-realtime-provider.tsx](../../../apps/builder/src/features/realtime/workspace-realtime-provider.tsx), [use-workspace-realtime-events.ts](../../../apps/builder/src/features/realtime/use-workspace-realtime-events.ts), [use-realtime-socket.ts](../../../apps/builder/src/features/realtime/use-realtime-socket.ts), [realtime-event-validation.ts](../../../apps/builder/src/features/realtime/realtime-event-validation.ts), [api/private.ts](../../../apps/builder/src/features/realtime/api/private.ts), [api/public.ts](../../../apps/builder/src/features/realtime/api/public.ts), [webchat-realtime.tsx](../../../apps/builder/src/features/integration-webchat/webchat-realtime.tsx), [realtime-token route](../../../apps/builder/src/app/api/guest/realtime-token/route.ts), [presence report route](../../../apps/builder/src/app/api/workspace-presence/report/route.ts), [guest messages route](../../../apps/builder/src/app/api/guest/messages/route.ts), [workspace-realtime-shell.tsx](../../../apps/builder/src/components/workspace-realtime-shell.tsx), [resolve-workspace-realtime-gates.ts](../../../apps/builder/src/lib/workspace/resolve-workspace-realtime-gates.ts), [layout.tsx](<../../../apps/builder/src/app/space/[workspaceId]/layout.tsx>), [next.config.ts](../../../apps/builder/next.config.ts).
- Subscriber và feature dùng realtime: [chat-realtime.tsx](../../../apps/builder/src/features/chat/chat-realtime.tsx), [whatsapp-call-realtime.tsx](../../../apps/builder/src/features/integration-whatsapp/calling/voip/whatsapp-call-realtime.tsx), [use-resync-call-recovery.ts](../../../apps/builder/src/features/integration-whatsapp/calling/voip/use-resync-call-recovery.ts).
- Điểm phát: [received-message.ts](../../../apps/worker/src/integration/handlers/received-message.ts), [send-message.ts](../../../apps/worker/src/chat/handlers/send-message.ts), [send-flow-step.ts](../../../apps/worker/src/chat/handlers/send-flow-step.ts), [whatsapp-call.ts](../../../apps/worker/src/integration/handlers/whatsapp-call.ts), [whatsapp-voip-signaling.ts](../../../apps/worker/src/integration/handlers/whatsapp-voip-signaling.ts), [whatsapp-call-finalize.ts](../../../apps/worker/src/integration/handlers/shared/whatsapp-call-finalize.ts), [whatsapp-call-permission-grant.ts](../../../apps/worker/src/chat/handlers/whatsapp-call-permission-grant.ts), [retry-realtime-member-revoke.ts](../../../apps/worker/src/default/handlers/retry-realtime-member-revoke.ts), [webchat message.ts](../../../integrations/webchat/src/handlers/message.ts), [webchat conversation.ts](../../../integrations/webchat/src/handlers/conversation.ts), [conversation/service.ts](../../../packages/business/src/conversation/service.ts), [create-outgoing.ts](../../../packages/business/src/message/create-outgoing.ts), [mutation-engine.ts](../../../packages/business/src/pipeline/mutation-engine.ts), [thread-control/service.ts](../../../packages/business/src/thread-control/service.ts), [workspace-member/service.ts](../../../packages/business/src/workspace-member/service.ts), [inbox-team/service.ts](../../../packages/business/src/enterprise/inbox-team/service.ts).
