# Nghiên cứu: Giả lập trả lời tin nhắn như người thật (Học phong cách từ lịch sử chat của trợ lý)

- **Ngày thực hiện:** 2026-12-26
- **Phạm vi:** InboxOS (`apps/worker`, `packages/business`, `packages/database`, `packages/ai`, `apps/builder`)
- **Mục tiêu:** Thu thập, phân tích và học cách trả lời từ lịch sử nhắn tin gần đây của **nhân viên/trợ lý người thật** (`senderType = "user"`), để AI Agent trả lời tự nhiên theo đúng phong cách của từng trợ lý (hoặc phong cách chuẩn của workspace) mà không bịa thông tin hay lộ danh tính AI.

---

## Mục lục

1. [Kết luận nhanh (TL;DR)](#1-kết-luận-nhanh-tldr)
2. [InboxOS đã có sẵn gì?](#2-inboxos-đã-có-sẵn-gì)
3. [So sánh 3 hướng tiếp cận](#3-so-sánh-3-hướng-tiếp-cận)
4. [Kiến trúc đề xuất (Hybrid: Style Distillation + Style-RAG + Human Pacing)](#4-kiến-trúc-đề-xuất)
5. [Thiết kế chi tiết 5 tầng](#5-thiết-kế-chi-tiết-5-tầng)
6. [Rủi ro, bảo mật & bẫy đặc thù của tiếng Việt](#6-rủi-ro-bảo-mật--bẫy-đặc-thù-của-tiếng-việt)
7. [Kế hoạch triển khai MVP theo giai đoạn](#7-kế-hoạch-triển-khai-mvp-theo-giai-đoạn)
8. [Câu hỏi còn mở cần chốt trước khi làm](#8-câu-hỏi-còn-mở-cần-chốt-trước-khi-làm)
9. [Tài liệu tham khảo](#9-tài-liệu-tham-khảo)

---

## 1. Kết luận nhanh (TL;DR)

**Không nên fine-tune model cho MVP.** Hướng tốt nhất cho InboxOS (nhanh, rẻ, cập nhật tức thì, dễ kiểm soát, không bịa giá) là **Hybrid 3 lớp**:

1. **Persona / Style Distillation (Offline job):** Thu thập cặp `(tin nhắn khách → chuỗi trả lời của trợ lý thật)` gần đây (đã lọc PII & nhiễu), trích xuất **hồ sơ phong cách (Style Profile)** theo 2 tầng:
   - *L1 — Stylometry (số liệu):* độ dài câu, tần suất xuống dòng / tách nhiều bong bóng (burst), emoji, dấu câu, cách xưng hô (`em/mình` — `anh/chị/bạn`), từ cửa miệng (`dạ`, `ạ`, `nhé`, `nha`).
   - *L2 — Rhetorical moves (hành vi):* cách mở đầu chào hỏi, cách trấn an/xin lỗi, cách hỏi lại thông tin, cách báo giá/chốt đơn, cách chuyển giao.
2. **Dynamic Few-Shot Style-RAG (Runtime):** Embed các cặp hội thoại mẫu chất lượng cao vào `pgvector` (tách biệt hoàn toàn khỏi KB sự thật). Khi khách nhắn, truy xuất top 3–5 cặp gần nhất theo **ý định/tình huống** để chèn vào prompt làm ví dụ mẫu (few-shot) động.
3. **Human-like Pacing & Delivery (Worker):** Giả lập nhịp trả lời giống người thật dựa trên chính thói quen của trợ lý đó: tách câu dài thành 2–3 bong bóng ngắn (burst messages), hiển thị `typing` theo công thức tốc độ gõ thực tế (có sàn/trần 1–3.5s), và tái sử dụng **Reply Guard 2 tầng** hiện có của `salesProfile` để chặn bịa giá & lộ từ `"bot"/"AI"`.

> **Nguyên tắc vàng:** **Tách biệt Style (cách nói) khỏi Facts (thông tin đúng).** Lịch sử chat chỉ quyết định *cách hành văn và nhịp nhắn*, tuyệt đối không làm nguồn chân lý cho giá, khuyến mãi, hay chính sách (những thứ đó luôn lấy từ `Product` / Knowledge Base).

---

## 2. InboxOS đã có sẵn gì?

Khảo sát repo cho thấy InboxOS đã có sẵn ~60% nền tảng cần thiết:

| Thành phần sẵn có | File / Schema | Vai trò tái sử dụng |
| --- | --- | --- |
| Lịch sử chat thật của trợ lý | `packages/database/src/schema/message.ts` | Lọc `senderType = 'user'`, `messageType = 'outgoing'`, `type = 'message'`, theo `senderId` (trợ lý cụ thể) hoặc toàn workspace. **Lưu ý:** `Message` là TimescaleDB hypertable nén, **không có FK**. |
| `pgvector` + HNSW index | `packages/database/src/schema/ai-embedding.ts`, `ai-conversation-embedding.ts` | Hạ tầng vector `vector(1536)` đã sẵn sàng để lưu style few-shot pairs. |
| Sales Persona & Version History | `packages/database/src/schema/ai-agent.ts`, `ai-agent-sales-profile-version.ts`, `docs/ai-agent-sales-profile.md` | Mẫu thiết kế chuẩn: JSON profile + immutable version history + propose/apply/revert (để admin duyệt trước khi áp dụng). |
| Reply Guard 2 tầng & Anti-bot disclosure | `apps/worker/src/integration/handlers/automated-response/sales-guard.ts` | Đã có sẵn chế độ buffered reply, Tier 1 kiểm tra giá/%, Tier 2 structured judge, chặn tự nhận là bot/AI, 1 lần rewrite. |
| Typing indicator & Debounce | `apps/worker/src/integration/handlers/automated-response/index.ts` | Đã có `sendTypingToChannel` lặp mỗi 4s và cơ chế Smart Delay / debounce queue. |
| Drafts của AI (học từ chỉnh sửa của nhân viên) | `packages/database/src/schema/ai-draft.ts`, `docs/ai-pause.md` | Docstring ghi rõ: *"phase 2 learns a staff style from them"*. Có thể kết hợp `AIDraft` (đặc biệt các draft nhân viên đã sửa rồi gửi) ở giai đoạn 2. |

---

## 3. So sánh 3 hướng tiếp cận

| Tiêu chí | A. Chỉ chèn Style Prompt (Distillation) | B. Hybrid: Distillation + Style-RAG + Pacing (Đề xuất) | C. Fine-tune / LoRA model riêng |
| --- | --- | --- | --- |
| Độ giống người thật | Trung bình (hay bị trôi giọng sau vài lượt) | **Rất cao** (giữ giọng sát từng tình huống nhờ few-shot thật) | Cao nhất về văn phong |
| Chống bịa giá / chính sách | Tốt | **Tốt** (tách riêng Style-RAG & Facts KB + Guard) | Kém hơn (dễ học thuộc giá cũ trong chat lịch sử) |
| Chi phí & vận hành | Rất thấp | **Thấp** (tận dụng `pgvector` + worker + provider sẵn có) | Cao (pipeline GPU, eval, hosting, re-train) |
| Cập nhật theo nhân viên mới | Tức thì (chạy lại job 1 phút) | **Tức thì** (thêm/xóa mẫu trong DB, không đụng model) | Chậm (train lại mỗi khi đổi người/kênh) |
| Multi-tenant (nhiều workspace / trợ lý) | Dễ | **Dễ** (scope theo `workspaceId` + `styleProfileId`) | Phức tạp (mỗi shop 1 adapter) |
| Rủi ro over-engineering | Thấp | Trung bình (nhưng cắt được thành MVP gọn) | Rất cao (không phù hợp MVP) |

---

## 4. Kiến trúc đề xuất

```mermaid
flowchart LR
    subgraph OFFLINE["1. Pipeline Thu thập & Học phong cách (BullMQ Job)"]
        M[("Message Hypertable\n(senderType = 'user')")] --> C["Collector & Turn Builder\nGom burst + ghép cặp Khách→Trợ lý"]
        D[("AIDraft\n(Phase 2: edited drafts)")] -.-> C
        C --> F["Quality Filter & PII Masking\nLọc SĐT, CCCD, STK, tin rác"]
        F --> L1["L1 Stylometry Analyzer\n(Code thuần, không tốn token)"]
        F --> L2["L2 LLM Style Distiller\n(Output.object -> Style Profile)"]
        F --> E["Embedder\n(vector 1536 -> Style Examples)"]
        L1 --> P[("AIStyleProfile\n(versioned, cần admin duyệt)")]
        L2 --> P
        E --> V[("AIStyleExample\n(pgvector HNSW)")]
    end

    subgraph ONLINE["2. Runtime Trả lời Giả lập (apps/worker)"]
        IN["Tin nhắn mới từ khách"] --> Q["Style-RAG Retriever\nTop 3-5 cặp mẫu (scoped workspaceId)"]
        V --> Q
        P --> COMP["Prompt Compiler\n1. Vai trò & Style Profile\n2. Few-shot mẫu thật\n3. Facts/Products/KB (nguồn sự thật)\n4. Quy tắc bắt buộc"]
        Q --> COMP
        KB[("Product & KB RAG")] --> COMP
        COMP --> LLM["LLM Sinh câu trả lời\n(JSON chunks hoặc text)"]
        LLM --> G["Sales/Style Guard 2 tầng\nChặn bịa giá, kiểm xưng hô,\nchặn từ bot/AI"]
        G --> PACE["Human Pacing Dispatcher\nTách bong bóng + Typing delay\n(min 1s, max 3.5s)"]
        PACE --> CH["Gửi ra kênh\n(Messenger/Zalo/WhatsApp...)"]
    end
```

---

## 5. Thiết kế chi tiết 5 tầng

### Tầng 1: Collector & Turn Builder (Gom lượt hội thoại thật)
Trong chat thực tế, người thật hiếm khi nhắn 1 bong bóng duy nhất. Nếu lấy từng row `Message` rời rạc sẽ mất ngữ cảnh.
- **Lọc dữ liệu đầu vào:**
  - `workspaceId` bắt buộc (đảm bảo tenant isolation).
  - Khoảng thời gian gần đây (mặc định 30–90 ngày gần nhất, giới hạn 300–1.000 lượt hội thoại chất lượng cao để kiểm soát chi phí).
  - Theo `senderId` (nếu học 1 trợ lý cụ thể) hoặc danh sách `senderId` được chọn (nếu học phong cách chung của team).
  - Chỉ lấy `type = 'message'`, `messageType IN ('incoming', 'outgoing')`, `deletedAt IS NULL`, bỏ `activity` và `system`.
  - Bỏ qua tin trả lời tự động / API / template (`senderType IN ('bot', 'api', 'system')`).
- **Gom burst (Turn Merging):**
  - Gom các tin liên tiếp của cùng 1 phía cách nhau `< 60 giây` thành 1 lượt (`customerTurn` và `agentTurn`).
  - Ghi lại **số lượng bong bóng**, **độ dài từng bong bóng**, và **khoảng cách giữa các bong bóng** — đây chính là dữ liệu nhịp nhắn (pacing profile) thật của trợ lý!
- **Lưu ý TimescaleDB:** Vì `Message` là hypertable nén không có FK, chỉ truy vấn có `createdAt >= ...` để Postgres partition-prune đúng chunk, tránh full scan; chạy trong BullMQ worker theo batch có giới hạn.

### Tầng 2: Quality Filter & PII Masking (Làm sạch & Bảo mật)
Trước khi gửi lịch sử chat cho LLM phân tích hoặc lưu làm few-shot:
- **Lọc nhiễu:** Bỏ các lượt quá ngắn/vô nghĩa (`"ok"`, `"."`, `"?"`, `"đã nhận"`, sticker trống), bỏ các lượt chứa lỗi/phàn nàn thô lỗ hoặc nhân viên gắt gỏng.
- **Ẩn danh PII (tuân thủ PDPD Việt Nam):**
  - Regex bắt buộc cho: SĐT Việt Nam (`0[35789]\d{8}`, `+84...`), email, CCCD/CMND (9/12 số), số tài khoản ngân hàng, mã đơn hàng, địa chỉ cụ thể, đường link token.
  - Thay thế bằng placeholder ổn định: `[PHONE]`, `[EMAIL]`, `[ID_CARD]`, `[BANK_ACCOUNT]`, `[ORDER_ID]`, `[CUSTOMER_NAME]`.
- **Khử thông tin giá cũ (Chống hallucination):** Thay/đánh dấu số tiền trong cặp few-shot mẫu hoặc thêm nhãn rõ trong prompt rằng *giá/ưu đãi trong ví dụ chỉ minh họa cách diễn đạt, tuyệt đối không được dùng lại*.

### Tầng 3: Style Distillation 2 lớp (L1 + L2)
Kết quả được lưu vào `AIStyleProfile` (có versioning giống `AIAgentSalesProfileVersion`):

- **L1 — Thống kê bằng code (0 token, cực chuẩn):**
  ```ts
  type StyleMetrics = {
    avgCharsPerBubble: number      // VD: 48 ký tự
    avgBubblesPerTurn: number      // VD: 2.1 tin / lượt
    medianPauseMsBetweenBubbles: number // VD: 1200ms
    emojiRate: number              // tỷ lệ lượt có emoji + top 5 emoji hay dùng
    usesPeriodAtEnd: boolean       // người Việt chat hay bỏ dấu chấm cuối câu
    greetingPatterns: string[]     // ["Dạ em chào anh/chị ạ", ...]
    closingPatterns: string[]      // ["Anh/chị cần thêm gì cứ nhắn em nha"]
    pronounPair: { self: string; customer: string } // { self: "em", customer: "anh/chị" }
  }
  ```
- **L2 — Phân tích hành vi bằng LLM (`Output.object()`, `temperature: 0`):**
  Trích xuất từ ~40–80 lượt tiêu biểu (đã lọc PII):
  - Mô tả giọng điệu ngắn gọn (`toneSummary`).
  - Các mẫu mở đầu / hỏi lại / xử lý từ chối / trấn an / chốt đơn (`rhetoricalMoves`).
  - Từ vựng & cụm cửa miệng đặc trưng (`preferredPhrases`) và từ cấm/không bao giờ dùng (`avoidPhrases`).
  - Quy tắc xuống dòng / tách ý.
- **Human-in-the-loop (Cực kỳ quan trọng):** Học xong **không tự động bật đè** lên agent đang chạy. Đề xuất lưu ở trạng thái `draft`/`proposal` kèm **bản xem trước + khung chat test mô phỏng (sandbox)** để admin duyệt, sửa câu chưa hợp lý rồi mới bấm **Apply** (đúng triết lý `Propose → Apply → Revert` của InboxOS).

### Tầng 4: Dynamic Style-RAG (Few-shot động theo tình huống)
- Lưu các cặp `(customerTextMasked, agentBubblesMasked, intentTag, sentiment, qualityScore)` trong bảng `AIStyleExample` (có `workspaceId`, `styleProfileId`, `embedding vector(1536)`).
- Tại runtime, embed tin nhắn khách hiện tại (hoặc dùng query nhẹ) → lấy top **3–5 cặp** giống tình huống nhất **cùng `workspaceId` và `styleProfileId`**.
- **Giới hạn cứng:** Dùng `LIMIT` chặt (3–5 mẫu), kèm cảnh báo hệ thống:
  > *"Các ví dụ bên dưới CHỈ dùng để học giọng điệu, cách xưng hô và cách tách câu. KHÔNG sao chép giá tiền, link, tồn kho hay chính sách từ ví dụ."*

### Tầng 5: Human Pacing & Guardrails
- **Structured Output hoặc Separator:** Cho phép AI trả về mảng `bubbles: string[]` (tối đa 3–4 bong bóng, **không tách** nếu chứa danh sách dài, link thanh toán, bảng giá chi tiết hoặc mã OTP/code).
- **Typing Delay thực tế:**
  ```ts
  delayMs = clamp(bubble.length / charsPerSecond * 1000, 1000, 3500)
  ```
  - Tốc độ gõ có thể suy ra trực tiếp từ L1 metrics (thường ~35–55 ký tự/giây) + jitter nhẹ ±15% để tránh đều tăm tắp như máy.
  - Bật `sendTypingToChannel` (đã có sẵn trong worker) trước mỗi bong bóng, nghỉ `600–1200ms` giữa 2 bong bóng.
- **Abort khi người thật nhảy vào:** Trước khi gửi mỗi bong bóng thứ 2, 3…, kiểm tra lại `aiPauseService.resolve()` và trạng thái `botEnabled` (tránh tình huống nhân viên đang chat mà bot vẫn nhả nốt bong bóng còn lại).
- **Kiểm tra xưng hô & chặn lộ AI:** Tái sử dụng `containsBotSelfDisclosure` + `evaluateSalesGuard` hiện có; có thể thêm regex nhẹ kiểm tra trượt xưng hô tiếng Việt (VD: đang xưng `em` đột ngột nhảy sang `tôi - bạn`).

---

## 6. Rủi ro, bảo mật & bẫy đặc thù của tiếng Việt

1. **Rò rỉ PII chéo khách hàng:** Nếu không mask SĐT/tên/địa chỉ khách cũ trước khi lưu `AIStyleExample`, AI có thể vô tình nhắc tên/SĐT khách A khi đang tư vấn khách B qua few-shot. **Giải pháp:** Mask PII trước khi embed và trước khi lưu DB.
2. **Học phải thói quen xấu:** Nhân viên có lúc trả lời cộc lốc, sai chính tả nặng, gắt khi khách khó tính, hoặc hứa sai chính sách. **Giải pháp:** Quality filter + cho phép admin chọn trợ lý chuẩn (`senderId`), loại trừ hội thoại cụ thể, và xem/xóa từng mẫu `AIStyleExample`.
3. **Ảo giác giá cũ (Stale Price Leak):** Ví dụ lịch sử ghi `"giá 199k nha chị"` nhưng hôm nay sản phẩm đã lên `249k`. **Giải pháp:** Chạy Tier 1 price verifier của `sales-guard.ts` + mask/annotate tiền tệ trong `AIStyleExample`.
4. **Trôi xưng hô tiếng Việt:** Khách xưng `"chị"`, nhưng lịch sử mẫu dùng `"anh/chị"` hoặc `"bạn"`. **Giải pháp:** Ưu tiên phát hiện xưng hô từ tin nhắn khách ở lượt hiện tại, neo cặp `self/customer` trong prompt, và hậu kiểm bằng regex.
5. **Độ trễ & chi phí:** Vừa buffered reply (chờ guard) vừa typing delay giả lập có thể làm khách chờ quá lâu. **Giải pháp:** Chỉ tính `typingDelay` *sau* khi LLM đã sinh xong (hoặc trừ đi thời gian LLM đã nghĩ/gõ). VD: LLM mất 1.8s mà target delay là 2.5s → chỉ sleep thêm 0.7s!
6. **Ràng buộc InboxOS cần tuân thủ:**
   - Mọi bảng mới (`AIStyleProfile`, `AIStyleExample`, `AIStyleAnalysisJob`) phải có index dẫn đầu bởi `workspaceId`, cascade purge theo đúng thứ tự (`workspace-purge` skill, invariant 24).
   - Mọi feature phải có public oRPC API trước UI (invariant 23, `cli-mcp-docs`).
   - Không import `db` trực tiếp trong `apps/` (invariant 9).
   - Mọi user-facing string dùng `useTranslations()` (invariant 7).
   - Job thu thập & phân tích lịch sử phải bọc `withBlockedOwnerGuard` (invariant 15).

---

## 7. Kế hoạch triển khai MVP theo giai đoạn

### Phase 1 — MVP (Nhanh, giá trị cao, ít rủi ro)
- Chọn 1 trợ lý (`senderId`) + khoảng thời gian (30–90 ngày).
- Worker job thu thập `Message` → gom burst → mask PII bằng regex → tính **L1 Stylometry** + gọi LLM **L2 Distillation** → lưu **Style Profile** (bản nháp).
- Giao diện duyệt **Style Profile** + **khung chat giả lập (Simulation Sandbox)** để chat thử và so sánh phản hồi trước/sau khi áp dụng style.
- **Apply** vào `AIAgent` (có version history + revert).
- Bổ sung public API `/v1/ai-agents/{id}/style-profile/*` (agent-first).

### Phase 2 — Style-RAG & Human Pacing
- Bảng `AIStyleExample` (`pgvector(1536)` + HNSW index) lưu cặp mẫu đã mask PII.
- Runtime retrieval top 3–5 cặp theo ngữ cảnh (tách biệt hoàn toàn khỏi KB/Product).
- Worker **Burst Message Dispatcher** với typing delay thông minh (trừ thời gian LLM đã xử lý + abort khi nhân viên xen vào).
- UI quản lý mẫu học (xem, tìm, ghim, xóa mẫu xấu).

### Phase 3 — Continuous Learning Loop (Tự học từ vận hành)
- Kết hợp bảng **`AIDraft`** đã có sẵn trong repo: so sánh `(draft AI soạn) vs (tin nhắn nhân viên sửa rồi gửi)` → tự động đề xuất cập nhật Style Profile & bổ sung mẫu mới khi nhân viên phải sửa nhiều.
- Thêm chế độ **Shadow Mode / Evaluation**: so sánh câu trả lời AI giả lập với câu trả lời thực tế của nhân viên trên 50 lượt gần nhất để chấm điểm độ giống phong cách và độ chính xác.

---

## 8. Câu hỏi còn mở cần chốt trước khi làm

1. **Phạm vi học phong cách:** Bạn muốn học theo **từng trợ lý cụ thể** (chọn nhân viên A, B để tạo các "nhân vật" khác nhau), hay gộp nhiều trợ lý thành **1 phong cách chung của shop**?
2. **Nguồn dữ liệu mặc định:** Có cần hỗ trợ lọc theo **kênh (channel/inbox)** riêng không (VD: Zalo cá nhân trả lời thân mật hơn Fanpage/WhatsApp)?
3. **Mục tiêu đầu tiên:** Bạn muốn ưu tiên làm **trang mô phỏng + học Style Profile (Phase 1)** trước để kiểm chứng độ giống người thật, hay đi thẳng cả **Style-RAG + tách bong bóng/delay (Phase 2)**?
4. **Dữ liệu hiện tại trên local:** Trên DB local hiện đã có đủ lịch sử tin nhắn thật (`senderType = 'user'`) để test chưa, hay cần script seed/import mẫu chat?

---

## 9. Tài liệu tham khảo

- Nội bộ InboxOS:
  - [docs/ai-agent-sales-profile.md](../../docs/ai-agent-sales-profile.md) — Kiến trúc Persona, Version History, Prompt 4 phần & Reply Guard 2 tầng.
  - [docs/ai-pause.md](../../docs/ai-pause.md) — State machine tạm dừng AI & `AIDraft` (phase 2 staff style learning).
  - [packages/database/src/schema/message.ts](../../packages/database/src/schema/message.ts) — Schema hypertable `Message`.
  - [packages/database/src/schema/ai-embedding.ts](../../packages/database/src/schema/ai-embedding.ts) — Schema `pgvector(1536)`.
- Nguồn ngoài:
  - Persona distillation (L1 stylometry + L2 rhetorical moves) & dynamic RAG few-shot selection for support agents.
  - Separation of style/persona RAG from factual grounding KB to avoid stale-fact hallucinations.
  - Human-like chat pacing: variable typing delays (min 1s, max 3.5s), semantic message splitting, and burst sequencing.
  - Vietnamese customer service pronoun consistency (`em/mình` — `anh/chị`) & PII masking aligned with Vietnam PDPD (Regex + NER placeholders).
