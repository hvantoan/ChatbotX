# Kế hoạch audit test theo từng module nhỏ

- Ngày: 2026-11-29
- Issue: GH-4 (branch `feat/cb-4-master-agent`)
- Trạng thái: Wave 0 đang chạy; chưa sửa test nội dung nào
- Công cụ inventory: `node scripts/test-suite-inventory.mjs <areas|builder|prefix|files|mocks>`

## 1. Kết luận

Bộ test hiện tại (3.226 file / 793.192 dòng / 31.160 case) quá lớn để audit một lượt: một
báo cáo duy nhất sẽ trộn hàng nghìn phát hiện ở nhiều mức rủi ro khác nhau, không ai duyệt
nổi và không thể verify từng thay đổi. Kế hoạch này chia audit thành **45 chunk module**,
mỗi chunk ≤ ~120 file và ≤ ~20k dòng, chạy theo 7 wave. Mỗi chunk đi theo cùng một quy trình
6 bước, kết thúc bằng một báo cáo riêng và (nếu được duyệt) danh sách sửa/xoá đã verify.

## 2. Baseline (đo bằng script, không ước lượng)

| Khu vực | File | LoC | Case | Mock-assert | skip | skipIf |
| --- | --- | --- | --- | --- | --- | --- |
| `apps/builder` | 1.204 | 240.162 | 9.290 | 1.133 | 2 | 0 |
| `packages/business` | 665 | 211.691 | 8.210 | 2.879 | 0 | 46 |
| `apps/worker` | 406 | 133.454 | 4.705 | 2.230 | 0 | 7 |
| `packages/database` | 185 | 50.639 | 1.878 | 172 | 0 | 54 |
| `integrations/whatsapp` + `messenger` | 128 | 31.097 | 1.297 | 156 | 0 | 0 |
| `packages/flow-config` | 77 | 17.404 | 1.004 | 0 | 0 | 0 |
| `integrations/*` còn lại (15 gói) | 214 | ~31.000 | ~800 | ~75 | 0 | 0 |
| `packages/*` còn lại | ~250 | ~45.000 | ~1.900 | ~250 | 0 | 0 |
| `apps/mcp-server`, `cli`, `realtime` | 32 | ~10.000 | ~340 | 0 | 0 | 0 |
| **Tổng** | **3.226** | **793.192** | **31.160** | **7.106** | **2** | **115** |

(3.265 là số đếm thô khi tính cả 39 file helper/fixture nằm trong `__tests__/`; số thật là
3.226 file test theo hậu tố `.test.*`, `.spec.*`, `.test-d.ts`.)

Tín hiệu chất lượng đã đo trên toàn repo:

- **7.106** chỗ assert trực tiếp lên mock (`expect(mock…).toHaveBeenCalled…`): business 2.879,
  worker 2.230, builder 1.133, database 172. Đây là dấu hiệu phổ biến nhất của test gắn
  implementation thay vì contract.
- **2** chỗ `test.skip` cố định (đều ở builder, có lý do: card UI tạm ẩn) và **115** chỗ
  `skipIf`/`runIf` trong 103 file — gần như toàn bộ là suite DB (`__tests__/integration`) tự
  skip khi không có DB. Chạy `packages/business` không DB cho ra **482 test bị skip**, nên số
  coverage đo ở chế độ đó thiếu hẳn phần DB.
- **4** snapshot: `public-spec-operations.test.ts.snap` 4.241 dòng,
  `mini-app/components.test.ts.snap` 1.679 dòng, `public-spec-mcp.test.ts.snap` 66 dòng,
  `plain-text-tiptap-editor-dom.test.tsx.snap` 9 dòng.
- **216** chỗ `as any` trong test; **9** file test có pragma che coverage/type.
- Không thấy fixture chứa credential thật.

## 3. Bằng chứng vì sao phải chia nhỏ

- Comment trong `packages/vitest-config/src/node.ts` và `.github/workflows/ci.yml` vẫn ghi
  builder có **248 file** (số đo lúc calibrate worker); hôm nay là **1.204** file, riêng
  `apps/builder/__tests__/` có 1.051 file phẳng. Suite đã tăng ~5x so với lúc các số đo hiệu
  năng đó được ghi.
- CI chạy 8 shard × 30 phút với `turbo run test --affected`. Mỗi file test phẳng thêm vào
  builder là tăng chi phí CPU của mọi PR đụng builder/business/database.
- `coverage.thresholds` (80% lines/functions/branches/statements) được khai trong preset
  nhưng **không job nào trong `.github/workflows/` chạy `--coverage`**; chỉ có script tay
  `pnpm test:coverage`. Ngưỡng coverage không thực sự gác cổng, trong khi escape hatch
  `VITEST_SKIP_COVERAGE_THRESHOLDS` vẫn tồn tại. Suite to lên nhưng không có thước đo phần chết.

## 4. Phân vùng audit

Mỗi chunk là một đơn vị audit độc lập, có selector chạy được và có báo cáo riêng.
Ưu tiên xếp theo chi phí × rủi ro (chi phí = LoC/case, rủi ro = tần suất đụng của module và
mức phụ thuộc mock).

### Wave 0 — Cơ chế gate (làm trước mọi thứ)

| ID | Phạm vi | Việc phải làm | Trạng thái |
| --- | --- | --- | --- |
| W0.1 | `ci.yml`, `packages/vitest-config` | Quyết định coverage gate: lane nào chạy `--coverage`, ngưỡng bao nhiêu, có giữ escape hatch không | đang đo |
| W0.2 | 987 file assert mock | Phân bố theo module để xếp hạng chunk | xong |
| W0.3 | helper builder/business | Rà helper dùng chung, chuẩn hoá trước khi sửa test | xong |
| W0.4 | skip/todo/pragma | Đóng skip có lý do; phát hiện lỗi Windows trong guard test | xong |
| W0.5 | 4 snapshot | Quyết định snapshot nào là contract, cái nào thay bằng assertion | xong |
| W0.6 | Comment số liệu cũ | Sửa "builder: 248 files" thành số thật | xong |

### Wave 1 — Builder core (1.204 file)

| ID | Module (bucket) | File | LoC | Selector |
| --- | --- | --- | --- | --- |
| B1 | `features/integration-whatsapp` | 69 | 20.305 | `__tests__/whatsapp-*` |
| B2 | Không map vào feature/lib (route handler, i18n, parity) | 155 | 17.911 | `files unmapped` |
| B3 | `features/channel-connect` | 36 | 10.460 | `__tests__/connect-*`, `channel-*` |
| B4 | `lib/safe-action` (server action) | 60 | 9.881 | `__tests__/*-action.test.ts` |
| B5 | `lib/orpc` + `lib/rate-limit` | 68 | 19.984 | `__tests__/*-public-api.test.ts`, `orpc-*` |
| B6 | `lib/auth` + `lib/log` + `lib/*` nhỏ | ~60 | ~13.000 | `__tests__/*auth*`, `*token*` |
| B7 | `features/contacts` | 43 | 9.415 | `__tests__/contact-*`, `contacts-*` |
| B8 | `features/broadcasts` | 44 | 9.314 | `__tests__/broadcast*` |
| B9 | `features/integration-google-ads` | 30 | 8.598 | `__tests__/google-ads-*` |
| B10 | `features/messages` + `conversations` | 56 | 12.797 | `__tests__/message-*`, `chat-*` |
| B11 | `features/contact-filter` | 15 | 5.778 | `__tests__/contact-filter-*` |
| B12 | `features/flows` + `pipelines` | ~72 | ~9.700 | `src/features/flows/**/*.test.*` |
| B13 | Nhóm ads/meta (`ads`, `ads-campaign`, `meta-conversions`, `facebook-marketing-messages`) | 71 | 12.759 | `__tests__/ads-*`, `capi-*`, `marketing-*` |
| B14 | Nhóm kênh còn lại (webchat, messenger, zalo, line, tiktok, instagram, threads) | ~50 | ~14.000 | `__tests__/*webchat*`, `*messenger*` |
| B15 | `features/common` + templates + feature nhỏ còn lại | ~110 | ~12.000 | phần dư sau B1–B14 |

### Wave 2 — `packages/business` (665 file)

| ID | Module | File | LoC |
| --- | --- | --- | --- |
| U1 | `template-*` (sync, install, uninstall, authorization) | 116 | 32.175 |
| U2 | `contact-*` | 48 | 18.744 |
| U3 | `broadcast-*` | 17 | 9.580 |
| U4 | `integration-*` (flat) | 38 | 9.382 |
| U5 | `pipeline-*` | 17 | 7.809 |
| U6 | `whatsapp-*` (call/voip/thread-control) | 15 | 6.679 |
| U7 | `google-*` | 21 | 6.479 |
| U8 | `ai-*` | 12 | 6.067 |
| U9 | `ads-*` + `meta-*` + `facebook-*` | 29 | 11.357 |
| U10 | `workspace-*`, `tenant-*`, `user-*`, `quota-*` | 18 | 3.173 |
| U11 | `src/**` colocated (`integration` 40f/21,6k, `connection`, `webshop`, `master-agent`, …) | 81 | 27.986 |
| U12 | Phần dư: flow, inbound, comment, message, tag, appointment, ecommerce | ~60 | ~20.000 |

### Wave 3 — `apps/worker` (406 file)

| ID | Module | File | LoC |
| --- | --- | --- | --- |
| K1 | `received-message` + `send-*` | 18 | 19.577 |
| K2 | `whatsapp-*` (call, voip, flow-response, identity) | 14 | 8.558 |
| K3 | `coexist-*` | 16 | 6.144 |
| K4 | `comment-*` | 7 | 6.059 |
| K5 | `flow-*` + `send-flow-step` | 6 | 4.858 |
| K6 | `ai-*` | 15 | 4.638 |
| K7 | `sync-*` + `trigger-*` | 26 | 7.729 |
| K8 | `__tests__/integration` (opt-in DB, `test:db`) | 13 | — |
| K9 | Phần dư: purge, export, schedule, scan, heavy, sequence, process, webhook | ~100 | ~25.000 |

### Wave 4 — Database & contracts

| ID | Module | File | LoC |
| --- | --- | --- | --- |
| D1 | `__tests__/contact-*` | 25 | 10.919 |
| D2 | schema parity/constraint (`schema-default-parity`, FK cascade) | ~30 | ~8.000 |
| D3 | repository còn lại + partitioning/backfill/sharded | ~50 | ~15.000 |
| D4 | `__tests__/integration` (DB-backed, opt-in) | 53 | — |
| D5 | `packages/flow-config` | 77 | 17.404 |

### Wave 5 — Integrations

Chia theo gói: whatsapp (67f/18,2k), messenger (61f/12,9k), instagram-facebook (33f),
instagram (31f), facebook-ads (23f), google-ads (16f), tiktok (16f), zalo (16f), telegram
(10f), meta-catalog (9f), threads (8f), line (8f), woocommerce/shopify/meta-conversions (3f
mỗi gói), các gói email/SMS nhỏ (≤ 3f mỗi gói). Mỗi gói = 1 chunk.

### Wave 6 — Packages phụ trợ & apps nhỏ

`packages/utils` (49f/8k), `analytics` (26f/6,8k), `variables` (19f/6,3k), `connections`
(11f/5,9k), `auth` (21f/5,2k), `ai` (26f/4,4k), `mini-app` (12f/3,9k), `channel-registry`
(3f/3,6k), các gói ≤ 10 file gộp thành 3 chunk; `apps/mcp-server` (14f), `realtime` (11f),
`cli` (6f), `javascript-executor` (3f) gộp thành 2 chunk.

## 5. Quy trình cho mỗi chunk (6 bước, lặp lại y hệt)

1. **Inventory**: `node scripts/test-suite-inventory.mjs prefix <path>`; ghi file/LoC/case/
   mock-assert. Đo thời gian chạy thật của chunk để có số trước/sau, không ước lượng.
2. **Đọc theo cụm, không theo file lẻ**: gom file theo *source module* chúng kiểm tra. Một
   source module bị 5–10 file phủ là dấu hiệu trùng lặp cần gộp.
3. **Phân loại từng file** vào 1 trong 6 nhãn: `contract-ok`, `impl-coupled`,
   `duplicate`, `deceptive`, `stale`, `missing`.
4. **Quyết định + bằng chứng**: theo bảng §6. Không xoá/gộp nếu chưa có bằng chứng.
5. **Áp dụng** (chỉ khi được duyệt): sửa từng nhóm nhỏ, chạy lại chunk, chạy `pnpm lint` nếu
   đụng source, và mutation spot-check cho file vừa sửa.
6. **Báo cáo module**: theo template §7, nộp vào
   `plans/reports/audit-<date>-<issue>-<module>.md` và cập nhật scoreboard §8.

## 6. Bảng quyết định (bắt buộc bằng chứng)

| Quyết định | Được phép khi | Bằng chứng tối thiểu |
| --- | --- | --- |
| `keep` | Test bảo vệ contract thật, fail khi có bug | Nêu contract + assert quan sát được |
| `repair` | `impl-coupled` / `deceptive` | Chỉ ra assert vô nghĩa và assert thay thế; test mới fail khi tái tạo bug |
| `merge` | Nhiều file cùng contract, cùng lớp | Danh sách case giữ lại; không mất case có giá trị |
| `lower-layer` (jsdom → node, e2e → integration) | Test không cần DOM/DB thật | Chạy lại pass ở lớp thấp hơn, nhanh hơn đo được |
| `retire` (xoá) | `duplicate` hoặc `stale` | (a) contract đã được phủ ở nơi khác còn sống, **và** (b) test bị xoá không kill thêm mutation nào so với phần còn lại |
| `add` | `missing` với rủi ro đã nêu | Mô tả lỗi/quyền/biên chưa phủ + test fail trước khi fix |

Nguyên tắc cứng: không hạ assertion, không nới mock, không xoá test để có màu xanh. Mọi
`retire` phải kèm mutation spot-check (3–5 mutation/chunk).

## 7. Template báo cáo một module

```text
# Audit <module> — <ngày>
## Baseline: file / LoC / case / mock-assert / thời gian chạy
## Bản đồ phủ: source module → các file test phủ nó (đếm trùng lặp)
## Phát hiện theo lớp (kèm file:line, severity Critical/Important/Minor)
## Quyết định: keep/repair/merge/lower-layer/retire/add + bằng chứng
## Đã áp dụng vs đề xuất (và lý do nếu chưa áp dụng)
## Bảo vệ còn lại sau thay đổi (test nào giữ contract nào)
## Chi phí trước/sau (file, case, giây) + mutation spot-check
## Khoảng trống chưa phủ + câu hỏi mở
```

## 8. Scoreboard

| Chunk | Trạng thái | Critical/Important | Case trước → sau | Giây trước → sau |
| --- | --- | --- | --- | --- |
| W0.1 | đang đo | coverage gate không chạy ở CI | — | — |
| W0.2 | xong | — | — | — |
| W0.3 | xong | 1 Important (template-guard-mocks, chuyển U1) | — | — |
| W0.4 | xong | 1 Important (guard test sai đường dẫn trên Windows) | 1 todo → 1 test thật | — |
| W0.5 | xong | 1 Important (tiptap DOM snapshot, chuyển B15) | — | — |
| W0.6 | xong | — | — | — |
| B1 … B15 | chưa làm | | | |
| U1 … U12 | chưa làm | | | |
| K1 … K9 | chưa làm | | | |
| D1 … D5 | chưa làm | | | |
| I1 … (integrations) | chưa làm | | | |
| P1 … (packages phụ trợ) | chưa làm | | | |

## 9. Lệnh chạy một chunk

```bash
# QUAN TRỌNG: `pnpm --filter X test -- <pattern>` KHÔNG lọc file — vitest nhận "--"
# như một tham số và chạy toàn bộ suite (đã kiểm chứng: yêu cầu 1 file, 665 file chạy).
# Dùng `exec vitest run <pattern>`:

# builder
pnpm --filter builder exec vitest run __tests__/whatsapp-
# business / worker / database / flow-config
pnpm --filter @inboxos.io/business exec vitest run __tests__/template-
pnpm --filter worker exec vitest run __tests__/coexist-
pnpm --filter @inboxos.io/database exec vitest run __tests__/contact-
# suite DB-backed (opt-in, cần .env + DB dùng một lần)
pnpm --filter worker test:db
pnpm --filter @inboxos.io/business test:db
# coverage một workspace, không để ngưỡng làm đỏ khi đang đo
set "VITEST_SKIP_COVERAGE_THRESHOLDS=1" && pnpm --filter @inboxos.io/business exec vitest run --coverage --coverage.reporter=text-summary
```

Mỗi chunk chạy **một mình** (một worker) để số đo thời gian có nghĩa.

## 10. Rủi ro & rollback

- Xoá test sai làm mất lưới an toàn → chỉ xoá sau mutation spot-check; mỗi nhóm sửa là một
  commit riêng để revert độc lập.
- Sửa nhiều module cùng lúc làm CI đỏ khó truy → một chunk = một PR/commit.
- Thay đổi helper dùng chung (W0.3) ảnh hưởng mọi module → làm trước, verify toàn bộ
  `apps/builder` + `packages/business` trước khi audit nội dung.

## 11. Câu hỏi mở

1. Coverage gate đặt ở đâu và ngưỡng bao nhiêu (đang chờ số đo 6 workspace)?
2. Có chuẩn hoá 1.051 file test phẳng trong `apps/builder/__tests__/` về colocated
   `src/features/<x>/__tests__/`? Việc này ảnh hưởng mọi chunk Wave 1.
3. Có chunk nào được phép `retire` mà không cần mutation spot-check? Mặc định là không.
4. Thời điểm chạy Wave 4 (`test:db`) vì cần DB dùng một lần và `.env`.
