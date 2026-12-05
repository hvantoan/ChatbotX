# DESIGN.md — inboxOS Design System

> Nguồn sự thật duy nhất về giao diện của inboxOS (builder, shop, widget, email). Mọi trang, component, layout mới phải theo file này. Khi code và file này lệch nhau, sửa code theo file này — hoặc sửa file này trước trong cùng PR nếu quyết định thay đổi.
>
> Token sống trong `packages/ui/src/styles/default.css` (mặc định) và `apps/builder/src/app/themes.css` (theme white-label). Component nền: `packages/ui/src/components/ui/*` (shadcn trên Base UI + Tailwind v4).

---

## 0. Tóm tắt 30 giây

| Câu hỏi | Trả lời |
|---|---|
| Phong cách? | **Minimal UI** — nội dung là chính, khung giao diện lùi lại. Nền trắng/slate, viền mảnh, **không bóng** trên phần tử nằm trong trang, màu chỉ dùng khi mang nghĩa. Xem §1.1. |
| Màu chính? | Emerald theo logo. Nút/link dùng `primary` (emerald-700 `#047857`), **không** dùng thẳng `#10B981` cho chữ hay nền nút có chữ trắng. |
| Viết màu thế nào? | Chỉ dùng token Tailwind ngữ nghĩa: `bg-primary`, `text-muted-foreground`, `bg-success/10`… Không hex, không `text-emerald-700`, không `bg-amber-50` trong component. |
| Font? | Font hệ thống của OS (San Francisco / Segoe UI / Roboto…) — **không nạp web font**. Chỉ wordmark logo dùng Inter (đã vẽ sẵn trong SVG). |
| Icon? | Lucide (`lucide-react`), stroke mặc định, cỡ 16/20/24. Logo kênh dùng `@icons-pack/react-simple-icons`. Không emoji làm icon. |
| Bo góc? | `--radius: 0.625rem` (10px). Input/nút `rounded-md`, card `rounded-xl`, dialog `rounded-2xl`. |
| Animation? | 150–200ms, `ease-out`, chỉ `opacity`/`transform`/màu. Tôn trọng `prefers-reduced-motion`. |
| Dark mode? | Có — mọi màn hình phải đúng ở cả hai chế độ. |
| Mỗi màn hình mấy nút chính? | Một. Còn lại là `outline`/`ghost`. |
| White-label? | Tenant chỉ đổi được nhóm màu thương hiệu (`primary`, `ring`, `sidebar-primary`, `chart-*`). Màu trạng thái, neutral, layout là cố định. |

---

## 1. Định vị & nguyên tắc

**inboxOS** là SaaS chatbot đa kênh dùng AI: hộp thư chung (Messenger, Instagram, WhatsApp, Zalo, Telegram, TikTok, LINE, webchat…), flow builder, AI agent, broadcast, CRM pipeline, shop. Người dùng là chủ shop, nhân viên CSKH, marketer — **không phải kỹ sư**. Họ mở app cả ngày, trên laptop và điện thoại.

Tính cách: **thân thiện, gọn, đáng tin**. Như một đồng nghiệp giỏi việc — không phải đồ chơi, không phải bảng điều khiển máy bay.

### 5 nguyên tắc (thứ tự ưu tiên khi xung đột)

1. **Rõ trước, đẹp sau.** Người dùng phải biết ngay *đang ở đâu, việc gì cần làm, bấm gì tiếp*. Nhãn bằng chữ thắng icon trơn; trạng thái bằng chữ + màu thắng màu trơn.
2. **Một việc chính mỗi màn hình.** Một nút `primary`. Tùy chọn nâng cao ẩn sau "Nâng cao", accordion, hoặc sheet (progressive disclosure).
3. **AI minh bạch.** Nội dung do AI tạo luôn có nhãn, luôn sửa/hoàn tác được, và luôn có đường chuyển cho người thật. Không để AI "âm thầm" gửi tin thay người dùng mà không có dấu hiệu.
4. **Phản hồi tức thì.** Mọi thao tác có phản hồi trong 100ms (trạng thái nhấn, spinner trên nút, optimistic update). Tác vụ >1s có skeleton hoặc tiến độ; tác vụ nền có toast + nơi xem kết quả.
5. **Nhất quán hơn sáng tạo.** Dùng lại component trong `packages/ui` trước. Pattern mới chỉ thêm khi đã ghi vào file này.

### 1.1 Hướng phong cách: Minimal UI

Mục tiêu: người dùng nhìn thấy **dữ liệu của họ** (hội thoại, liên hệ, flow), không phải khung giao diện. Mỗi phần tử trên màn hình phải trả lời được "bỏ đi thì người dùng mất gì?" — không trả lời được thì bỏ.

| Quy tắc | Làm | Không làm |
|---|---|---|
| **Màu có nghĩa** | Neutral (slate) cho 90% màn hình. `primary` chỉ cho: nút chính, link, trạng thái đang chọn/đang bật, focus. Màu trạng thái chỉ khi có trạng thái thật. | Tô màu tiêu đề, nền section, icon trang trí; dùng màu để "cho đẹp". |
| **Phân cấp bằng chữ và khoảng trắng** | Cỡ chữ, độ đậm, `text-muted-foreground`, khoảng cách `gap-6/8` giữa nhóm. | Đóng khung mọi thứ trong card; card lồng card. |
| **Viền thay bóng** | Viền `border` 1px cho card, input, bảng. Bóng chỉ cho lớp **nổi** thật (dropdown, popover, dialog, sheet, toast). | `shadow-*` trên nút, input, card, tab, hàng bảng. |
| **Ít khung** | Section trong trang = tiêu đề + nội dung trên nền trang, ngăn bằng khoảng trắng hoặc `Separator`. Card chỉ khi là một đối tượng độc lập (một kênh, một flow, một KPI). | Bọc cả trang cài đặt trong một card to. |
| **Hành động phụ lùi lại** | Hành động trên hàng bảng/item ở dạng `ghost`, hiện rõ khi hover **và** khi focus; trên thiết bị cảm ứng luôn hiện qua menu `…`. | Xếp 4–5 nút có viền trên mỗi hàng. |
| **Icon đơn sắc** | Icon cùng màu chữ hoặc `text-muted-foreground`; icon chỉ đi kèm nhãn, không đứng làm trang trí. | Icon màu, icon trong vòng tròn tô màu, minh họa lớn. |
| **Badge tiết chế** | Badge không viền: `bg-<token>/10 text-<token>`. Tối đa 1–2 badge mỗi item. Trạng thái "bình thường" (vd. Đang hoạt động) có thể chỉ là chấm nhỏ. | Badge cho mọi thuộc tính; badge viền đậm. |
| **Trạng thái rỗng gọn** | Icon Lucide `size-10 text-muted-foreground` + 1 dòng tiêu đề + 1 dòng mô tả + 1 nút. | Ảnh minh họa, mascot, đoạn văn dài. |
| **Mật độ vừa phải** | Danh sách/bảng: hàng cao 44–52px; form: 1 cột, rộng tối đa `max-w-xl` cho field. | Nhồi nhiều cột field trên desktop; khoảng trắng to vô nghĩa. |

Minimal **không** có nghĩa là giấu thông tin: nhãn chữ, trạng thái lỗi, focus ring, vùng bấm 44px và độ tương phản AA vẫn bắt buộc (§11).

---

## 2. Thương hiệu & logo

### File logo (`apps/builder/public/brand/`)

| File | Dùng khi |
|---|---|
| `logo-icon.svg` | Avatar, favicon lớn, sidebar thu gọn, loading splash. |
| `logo-full.svg` | Wordmark chữ sáng `#F8FAFC` — **chỉ trên nền tối** (sidebar dark, trang auth nền tối). |
| `logo-full-dark.svg` | Wordmark cho nền sáng. |
| `favicon/*` | Favicon; `favicon.svg` tự đổi màu theo `prefers-color-scheme`. |

### Quy tắc
- **Khoảng trống tối thiểu** quanh logo = chiều cao khay "OS" (≈ 1/4 chiều cao icon).
- **Cỡ tối thiểu**: icon 16px, logo đầy đủ 96px chiều ngang.
- **Không**: đổi màu logo ngoài emerald/trắng, kéo giãn, thêm bóng/gradient, đặt lên ảnh rối, xoay.
- White-label: khi tenant có logo riêng (`TenantProvider`), luôn dùng logo tenant; không hiển thị logo inboxOS trong app của tenant.
- Wordmark viết **`inboxOS`** — chữ thường "inbox", hoa "OS". Không viết "InboxOS"/"Inbox OS" trong UI (tên kỹ thuật trong code giữ nguyên).

---

## 3. Màu sắc

### 3.1 Thang emerald của thương hiệu (tham chiếu)

| Bậc | Hex | Dùng cho |
|---|---|---|
| 50 | `#ECFDF5` | Nền nhấn rất nhẹ (row được chọn, banner thành công nhẹ) |
| 100 | `#D1FAE5` | Nền badge/chip |
| 200 | `#A7F3D0` | Viền nhấn |
| 400 | `#34D399` | **Primary trong dark mode** |
| 500 | `#10B981` | **Màu logo.** Minh họa, icon lớn, điểm nhấn trang trí, chart. ⚠️ Chữ trắng trên nền này chỉ 2.54:1 — **không dùng làm nền nút có chữ**. |
| 600 | `#059669` | Hover cho phần tử trang trí |
| 700 | `#047857` | **Primary trong light mode** (chữ trắng 5.48:1 — đạt AA) |
| 800 | `#065F46` | Hover/pressed của primary light |
| 950 | `#022C22` | Chữ trên nền primary trong dark mode (7.88:1) |

Component **không** tham chiếu bảng này trực tiếp — chỉ qua token ở 3.2.

### 3.2 Token ngữ nghĩa (bắt buộc dùng)

Neutral theo **slate** (hơi xanh lạnh, khớp `#0F172A`/`#F8FAFC` trong logo).

| Token (Tailwind) | Light | Dark | Dùng cho |
|---|---|---|---|
| `background` | `#FFFFFF` | `#020617` (slate-950) | Nền trang |
| `foreground` | `#0F172A` (slate-900) | `#F8FAFC` | Chữ chính |
| `card` / `popover` | `#FFFFFF` | `#0F172A` | Bề mặt nổi |
| `muted` | `#F1F5F9` | `#1E293B` | Nền phụ, vùng tắt, skeleton |
| `muted-foreground` | `#64748B` (4.76:1) | `#94A3B8` (6.96:1) | Chữ phụ, helper text, timestamp |
| `secondary` / `accent` | `#F1F5F9` | `#1E293B` | Nút secondary, hover ghost |
| `border` / `input` | `#E2E8F0` | `rgb(255 255 255 / 10%)` / `15%` | Viền, divider, viền input |
| `primary` | `#047857` | `#34D399` | Nút chính, link, tab/menu active, focus |
| `primary-foreground` | `#FFFFFF` | `#022C22` | Chữ trên `primary` |
| `ring` | `#10B981` | `#34D399` | Vòng focus (`ring-ring/50`, 3px) |
| `sidebar*` | slate-50 nền, active = `primary` | slate-900 nền | Sidebar điều hướng |

### 3.3 Màu trạng thái (cố định, không theo tenant)

| Token | Light (fg / nền nhẹ) | Dark (fg / nền nhẹ) | Ý nghĩa |
|---|---|---|---|
| `success` | `#047857` / `#ECFDF5` | `#34D399` / `success/15` | Đã gửi, đã kết nối, hoàn tất, đang bật |
| `warning` | `#973C00` (amber-800) / `#FFFBEB` — badge `bg-warning/10` ≥ 4.5:1 | `#FBBF24` / `warning/15` | Sắp hết quota, cần chú ý, chờ duyệt |
| `info` | `#1D4ED8` / `#EFF6FF` (6.16:1) | `#60A5FA` / `info/15` | Gợi ý, thông tin, AI đang xử lý |
| `destructive` | `#B91C1C` (red-700) / `#FEF2F2` — chữ trắng và badge `bg-destructive/10` ≥ 4.5:1 | `#F87171` / `destructive/15` | Lỗi, xóa, ngắt kết nối, thất bại |

- Mỗi token có cặp `-foreground` để đặt chữ lên nền đặc.
- **Không bao giờ chỉ dùng màu**: luôn kèm icon (`CircleCheck`, `TriangleAlert`, `Info`, `CircleX`) hoặc chữ.
- Mẫu badge chuẩn (minimal, không viền): `bg-success/10 text-success`. Destructive: `bg-destructive/10 text-destructive`.

> Token đã có trong `default.css` (`bg-success`, `text-warning`, `bg-info/10`…). Code cũ còn dùng `text-amber-700`, `bg-emerald-500`… thô — thay dần khi đụng tới. Xem §13.

### 3.4 Chart

Thứ tự series cố định, phân biệt được với người mù màu đỏ-xanh:

| | Màu | Ghi chú |
|---|---|---|
| `chart-1` | `#10B981` emerald (= brand) | Series chính |
| `chart-2` | `#3B82F6` blue | |
| `chart-3` | `#F59E0B` amber | |
| `chart-4` | `#8B5CF6` violet | |
| `chart-5` | `#64748B` slate | "Khác"/so sánh kỳ trước |

Tối đa 5 series; nhiều hơn → gộp "Khác" hoặc đổi sang bảng. Gridline dùng `border`. Luôn có legend + tooltip + số thật. Đường so sánh kỳ trước nét đứt.

### 3.5 Màu kênh

Màu thương hiệu của kênh (xanh Messenger, xanh lá WhatsApp, xanh Zalo…) **chỉ** xuất hiện trong icon/badge kênh (`@icons-pack/react-simple-icons` hoặc SVG chính thức), cỡ ≤ 20px trong danh sách, ≤ 40px trong màn kết nối. Không dùng màu kênh làm nền khối lớn, nút, hay theme trang.

### 3.6 White-label

- Theme tenant = class `theme-<name>` trên `<body>` (`apps/builder/src/app/layout.tsx`). Theme chỉ được ghi đè: `--primary`, `--primary-foreground`, `--ring`, `--sidebar-primary`, `--sidebar-primary-foreground`, `--sidebar-ring`, `--chart-*`.
- **Không có theme = brand inboxOS (emerald)** — `:root` phải là emerald, không phải blue.
- Vì vậy component **không được** giả định primary là xanh lá: không viết "bấm nút xanh", không dùng `text-emerald-*` để nói "thành công" (dùng `success`).
- Theme tenant mới phải qua kiểm tra: `primary-foreground` trên `primary` ≥ 4.5:1 ở cả light và dark.

---

## 4. Typography

### Font
- **Font hệ thống** (`--font-sans` trong `default.css`): `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, …`. Không nạp web font — mọi chữ viết (Latin, tiếng Việt, CJK, Ả Rập, Do Thái) hiển thị bằng font gốc của OS, không tốn tải trang. Quyết định này có test bảo vệ: `apps/builder/__tests__/theme-fonts.test.ts` (đã thử Inter ở #1616 rồi quay lại ở #1630).
- Wordmark `inboxOS` dùng Inter nhưng chữ đã nằm trong SVG logo, không phụ thuộc font của app.
- `body` luôn có `antialiased` (grayscale smoothing).
- Mono: `ui-monospace, SFMono-Regular, Menlo, Consolas…` cho code, token, ID, biến `{{contact.name}}`.
- Bật `font-variant-numeric: tabular-nums` (`tabular-nums`) cho số trong bảng, thống kê, giá tiền, đồng hồ đếm.

### Thang chữ (web app)

| Vai trò | Class | Cỡ / line-height | Weight |
|---|---|---|---|
| Display (auth, onboarding, empty state lớn) | `text-3xl` | 30/36 | 700, `tracking-tight` |
| Tiêu đề trang (H1) | `text-2xl` | 24/32 | 600, `tracking-tight` |
| Tiêu đề section (H2) | `text-lg` | 18/28 | 600 |
| Tiêu đề card / dialog (H3) | `text-base` | 16/24 | 600 |
| Body | `text-sm` | 14/20 | 400 |
| Body thoáng (tin nhắn, bài dài) | `text-[15px]` | 15/24 | 400 |
| Label / nút | `text-sm` | 14/20 | 500 |
| Caption, helper, timestamp | `text-xs` | 12/16 | 400, `text-muted-foreground` |
| Số thống kê lớn | `text-3xl tabular-nums` | 30/36 | 600 |

- Cỡ nhỏ nhất **12px**; input trên mobile **16px** (`text-base md:text-sm`) để iOS không tự zoom.
- Tiếng Việt có dấu chồng: không dùng `leading-none`/`leading-tight` cho chữ thường nhiều dòng; tối thiểu `leading-snug` cho tiêu đề, 1.5 cho body.
- Độ dài dòng văn bản: tối đa ~70 ký tự (`max-w-prose`) cho mô tả, tài liệu, email.
- Không dùng chữ IN HOA cho câu dài; chỉ cho overline/label ≤ 2 từ với `text-xs font-medium tracking-wide uppercase`.
- Heading theo thứ tự h1 → h2 → h3, mỗi trang một `h1`.

---

## 5. Layout, khoảng cách, bo góc, độ nổi

### 5.1 Spacing
Lưới 4px. Dùng thang Tailwind: `1 (4) · 2 (8) · 3 (12) · 4 (16) · 6 (24) · 8 (32) · 12 (48)`.

| Ngữ cảnh | Giá trị |
|---|---|
| Icon ↔ chữ trong nút | `gap-2` |
| Các field trong form | `gap-4` (nhóm liên quan `gap-3`) |
| Padding card | `p-4` (mobile) / `p-6` (desktop) |
| Giữa các section trong trang | `gap-6` / `gap-8` |
| Padding vùng nội dung trang | `px-4 py-4 md:px-6 md:py-6` |

### 5.2 Khung app
- **Sidebar** trái (`packages/ui` `sidebar`): điều hướng cấp 1, có icon + nhãn; thu gọn thành icon có tooltip trên desktop; drawer trên mobile.
- **Header trang**: breadcrumb (khi sâu ≥ 3 cấp) → H1 + mô tả 1 dòng → hành động trang ở bên phải (nút primary cuối cùng, ngoài cùng bên phải; RTL đảo chiều tự động).
- **Nội dung**: trang danh sách/cài đặt `max-w-6xl`; form cài đặt `max-w-3xl`; inbox, flow builder, pipeline board dùng full width.
- Không cuộn ngang toàn trang trên mobile; bảng rộng cuộn ngang trong khung riêng.

### 5.3 Breakpoint
`sm 640 · md 768 · lg 1024 · xl 1280 · 2xl 1536`. Thiết kế mobile-first, kiểm tra tại 375, 768, 1024, 1440. Inbox: ≥ `lg` 3 cột, `md` 2 cột, `< md` 1 cột chuyển màn.

### 5.4 Bo góc (`--radius: 0.625rem`)

| Phần tử | Class |
|---|---|
| Badge, chip, tag | `rounded-md` (pill `rounded-full` cho số đếm/avatar) |
| Nút, input, select | `rounded-md` |
| Card, popover, dropdown | `rounded-xl` |
| Dialog, sheet, bubble tin nhắn | `rounded-2xl` |

### 5.5 Độ nổi
Phong cách **phẳng, viền mảnh**: phân cấp bằng viền `border` + nền, không bằng bóng.

| Mức | Dùng | Class |
|---|---|---|
| 0 | Mọi phần tử nằm trong trang: nút, input, select, card, tab, bảng, panel, node flow | `border` (nếu cần), **không bóng** |
| 1 | Dropdown, popover, tooltip, hover card | `shadow-md` |
| 2 | Dialog, sheet, drawer, toast | `shadow-lg` + overlay `bg-black/50` |

Ngoại lệ duy nhất: tab dạng pill đang chọn giữ `shadow-sm` để nổi khỏi nền `muted` (chỉ báo trạng thái chọn). Primitive trong `packages/ui` đã theo bảng này; khi thêm `shadow-*` ở code app, phải thuộc mức 1–2.

Không gradient trên nền, nút, card. Không glassmorphism ngoài overlay mờ của modal. Không texture/pattern nền.

### 5.6 Z-index
`0` nội dung · `10` sticky header/cột bảng · `20` sidebar · `40` dropdown/popover · `50` dialog/sheet · `100` toast · `1000` tooltip.

---

## 6. Iconography

- **Một bộ duy nhất: Lucide** (`lucide-react`). Không trộn Heroicons, Tabler, Material… Logo kênh/thương hiệu bên thứ ba: `@icons-pack/react-simple-icons` hoặc SVG chính thức.
- Cỡ: `size-4` (16, trong nút/input/menu — mặc định của `buttonVariants`), `size-5` (20, điều hướng sidebar, header), `size-6` (24, empty state nhỏ), `size-10`–`12` (empty state, onboarding).
- Stroke mặc định (2). Một kiểu outline cho cùng một cấp; không trộn filled/outline cùng hàng.
- Màu icon = màu chữ cạnh nó (`currentColor`); icon trang trí dùng `text-muted-foreground`.
- Nút chỉ có icon bắt buộc có `aria-label` + `Tooltip`, vùng bấm ≥ 36px desktop / 44px mobile.
- **Không dùng emoji làm icon** cấu trúc (menu, trạng thái, nút). Emoji chỉ là nội dung người dùng (tin nhắn, emoji picker).

Icon ngữ nghĩa cố định (dùng thống nhất toàn app):

| Ý nghĩa | Lucide |
|---|---|
| AI / do AI tạo | `Sparkles` |
| Flow / tự động hóa | `Workflow` |
| Hộp thư | `Inbox` |
| Liên hệ | `Users` / `User` |
| Broadcast | `Megaphone` |
| Chuyển người thật | `Hand` hoặc `UserRound` |
| Thành công / Cảnh báo / Lỗi / Thông tin | `CircleCheck` / `TriangleAlert` / `CircleX` / `Info` |

---

## 7. Chuyển động

- Thời lượng: **150ms** (hover, màu, nhấn), **200ms** (mở dropdown/popover/tooltip), **250ms** (dialog, sheet). Thoát nhanh hơn vào (~70%).
- Easing: `ease-out` khi vào, `ease-in` khi ra. Không bounce, không spring phóng đại.
- Chỉ animate `opacity`, `transform`, `color`/`background-color`. Không animate `width/height/top/left`.
- Chuyển động phải có nghĩa (nguồn → đích): sheet trượt từ cạnh, dropdown mở từ trigger, tin nhắn mới trượt nhẹ từ dưới.
- Cho phép: chỉ báo "đang gõ" 3 chấm, chữ AI stream ra, skeleton shimmer, pulse cho trạng thái "đang chạy".
- `prefers-reduced-motion: reduce` → tắt trượt/shimmer, giữ fade ≤ 100ms.
- Không chặn thao tác trong khi animation chạy.

---

## 8. Component — quy tắc dùng

Luôn import từ `@inboxos.io/ui/components/ui/*`. Chỉ tạo component mới khi không ghép được từ cái có sẵn.

### 8.1 Nút (`button-variants.ts`)

| Variant | Dùng | Số lượng |
|---|---|---|
| `default` (primary) | Hành động chính: Lưu, Tạo, Gửi, Xuất bản, Kết nối | **1 / màn hình hoặc dialog** |
| `outline` | Hành động phụ cạnh primary: Hủy, Xem trước, Xuất file | |
| `secondary` | Hành động phụ trong toolbar, card | |
| `ghost` | Hành động trong hàng bảng, icon button, menu | |
| `destructive` | Xóa, ngắt kết nối — **chỉ** trong dialog xác nhận hoặc vùng "Nguy hiểm" | |
| `link` | Điều hướng trong câu chữ | |
| `dashed` | "Thêm bước", "Thêm điều kiện" trong builder | |

- Cỡ: `default` h-9 cho app, `lg` h-10 cho auth/onboarding/landing, `sm` h-8 cho toolbar dày. Mobile: vùng bấm ≥ 44px.
- Nhãn là **động từ + đối tượng**: "Tạo flow", "Gửi broadcast" — không "OK", "Submit".
- Đang xử lý: nút `disabled` + spinner (`Loader2 animate-spin`) thay icon trái, giữ nguyên chữ, không đổi độ rộng.
- Thứ tự: trong footer dialog/form — `Hủy` (outline) trước, primary sau cùng.

### 8.2 Form
- Nhãn luôn hiển thị phía trên field (không dùng placeholder thay nhãn). Placeholder là ví dụ: "VD: Chào mừng khách mới".
- Trường không bắt buộc ghi "(tùy chọn)" (đã có `FormOptionalLabelBridge`) — mặc định coi là bắt buộc, tránh dấu `*` khắp nơi.
- Helper text dưới field (`text-xs text-muted-foreground`); lỗi thay thế helper, màu `destructive`, nói **nguyên nhân + cách sửa** ("Số điện thoại cần có mã quốc gia, VD: +84…").
- Validate khi blur, không khi gõ. Lỗi submit → focus field lỗi đầu tiên.
- Nhóm field liên quan bằng section có tiêu đề; form dài > 8 field → chia bước hoặc tab, có autosave hoặc cảnh báo khi rời trang chưa lưu.
- Dùng đúng `type` (`email`, `tel`, `url`, `number`) và `autocomplete`.
- Ô chọn một giá trị từ danh sách dùng `ComboboxField` (Autocomplete: gõ để lọc, chọn bằng bàn phím) — không dùng `Select`/`SelectField`; xem `.agents/rules/autocomplete-over-select.md`.
- Biến động (`{{contact.first_name}}`) hiển thị dạng chip mono, chèn qua nút "Chèn biến", không bắt người dùng gõ tay.

### 8.3 Dialog vs Sheet vs trang
| Dùng | Khi |
|---|---|
| `AlertDialog` | Xác nhận phá hủy/không hoàn tác. Tiêu đề hỏi rõ ("Xóa 12 liên hệ?"), mô tả hậu quả, nút destructive ghi đúng hành động ("Xóa 12 liên hệ"). Với xóa workspace/kênh: bắt gõ tên để xác nhận. |
| `Dialog` | Tác vụ ngắn ≤ 5 field (tạo tag, đổi tên). |
| `Sheet` (phải) | Xem/sửa chi tiết mà vẫn giữ ngữ cảnh danh sách (hồ sơ liên hệ, cấu hình bước flow). |
| `Drawer` (dưới) | Thay Dialog/Sheet trên mobile. |
| Trang riêng | Tác vụ dài, nhiều bước, hoặc cần deep link. |

Mọi modal: đóng bằng Esc, nút X, click overlay (trừ khi có thay đổi chưa lưu → hỏi lại).

### 8.4 Bảng & danh sách (`data-table`)
- Cột đầu là định danh dễ đọc (tên + avatar), không phải ID.
- Header: tìm kiếm trái, bộ lọc kế bên, hành động trang (primary) phải. Bộ lọc đang áp dụng hiện dạng chip có nút xóa.
- Hành động trên hàng: tối đa 1–2 icon `ghost` + menu `…`. Chọn nhiều → thanh hành động hàng loạt hiện ở trên/dưới.
- Số, ngày, tiền căn phải + `tabular-nums`; ngày tương đối ("5 phút trước") có tooltip ngày giờ đầy đủ theo timezone người dùng.
- Danh sách > 50 mục: phân trang cursor hoặc virtualize.
- Hỗ trợ sắp xếp cột với `aria-sort`.

### 8.5 Trạng thái & badge
- `Badge` cho trạng thái: chữ + màu token §3.3 (không viền, §1.1) + (khuyến nghị) chấm/icon. VD: `● Đang bật` (success), `● Bản nháp` (muted), `● Lỗi gửi` (destructive), `● Đã lên lịch` (info).
- `Switch` cho bật/tắt có hiệu lực ngay (bật flow, bật AI); `Checkbox` cho lựa chọn cần bấm Lưu.

### 8.6 Phản hồi
- **Toast (`sonner`)**: xác nhận ngắn ("Đã lưu flow"), tự ẩn 4s; lỗi không tự ẩn và có nút "Thử lại". Hành động xóa/hàng loạt có nút "Hoàn tác" khi có thể. Toast không cướp focus (`aria-live="polite"`).
- **Alert inline**: vấn đề kéo dài gắn với trang (kênh mất kết nối, sắp hết quota, trial sắp hết) — đặt đầu trang, có nút hành động ("Kết nối lại").
- **Loading**: skeleton theo đúng hình nội dung cho tải trang/danh sách; spinner chỉ trong nút hoặc vùng nhỏ. Giữ chỗ để không nhảy layout.
- **Empty state**: icon lớn muted + tiêu đề nói điều gì đang trống + 1 câu lợi ích + 1 nút primary + (tùy chọn) link hướng dẫn/template. VD: "Chưa có flow nào — Tạo flow đầu tiên để tự động trả lời khách 24/7. [Tạo flow] [Dùng template]".
- **Lỗi tải**: nói chuyện gì xảy ra + nút "Thử lại"; không hiển thị stack trace hay mã lỗi thô (mã đặt nhỏ, có thể copy để gửi support).

### 8.7 Focus & bàn phím
Focus ring chuẩn: `focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:border-ring` (đã có trong button/input). Không xóa outline. Thứ tự Tab theo thứ tự nhìn. Có phím tắt cho thao tác lặp nhiều (inbox: `j/k` chuyển hội thoại, `Ctrl/⌘+Enter` gửi, `/` tìm kiếm) và hiển thị trong tooltip.

---

## 9. Pattern theo khu vực sản phẩm

### 9.1 Inbox (màn hình dùng nhiều nhất — ưu tiên tốc độ)
- 3 cột: danh sách hội thoại (320–360px) · luồng tin nhắn (co giãn) · hồ sơ liên hệ (320px, đóng được).
- Item hội thoại: avatar + icon kênh nhỏ ở góc avatar, tên, preview 1 dòng, thời gian, chấm chưa đọc (`primary`), nhãn người phụ trách. Chưa đọc = chữ đậm 600, không đổi nền cả hàng.
- Bubble: khách — `bg-muted` trái; agent/người — `bg-primary text-primary-foreground` phải; **bot/AI — `bg-card border` phải, có nhãn nhỏ `Sparkles · AI` hoặc `Workflow · Flow`**. Ghi chú nội bộ — `bg-warning/10 border-warning/20`, nhãn "Ghi chú nội bộ".
- Composer cố định đáy, tôn trọng `safe-area-inset-bottom`; chỉ báo kênh và cửa sổ 24h (WhatsApp/Messenger) hiển thị ngay trên composer khi sắp/đã hết.
- Trạng thái gửi trên từng tin: đang gửi (mờ) → đã gửi → đã xem; lỗi gửi hiện icon đỏ + "Gửi lại".

### 9.2 AI agent & nội dung AI
- Mọi chỗ AI tạo nội dung (trả lời gợi ý, tóm tắt, sinh flow, sinh template) dùng icon `Sparkles` và nhãn "AI".
- Gợi ý AI hiện ở dạng **nháp có thể sửa** trước khi gửi, với nút "Dùng", "Sửa", "Bỏ qua".
- Khi AI đang trả lời: chỉ báo 3 chấm, sau đó stream chữ. Có nút "Dừng".
- Hiển thị khi AI chuyển cho người ("AI đã chuyển hội thoại cho nhân viên — lý do: khách hỏi hoàn tiền") bằng tin hệ thống giữa luồng (`text-xs text-muted-foreground`, căn giữa).
- Màn hình huấn luyện/cấu hình AI: chia **Vai trò → Kiến thức → Mục tiêu → Kiểm thử**; luôn có khung chat thử nghiệm ngay bên cạnh (simulator).
- Không nhân hóa quá đà (không mascot nói chuyện, không "tôi là trợ lý siêu thông minh").

### 9.3 Flow builder (canvas)
- Nền canvas `bg-muted` có lưới chấm mờ (chấm `border`), node là `card` `rounded-xl border` (không bóng; node đang kéo mới được `shadow-md`).
- Header node có icon loại bước + màu nhận diện **nhạt** theo nhóm (Tin nhắn / Logic / Hành động / AI / Tích hợp) — dùng 5 màu chart ở độ 10–15% cho nền icon, không tô cả node.
- Cổng nối: success/default (`primary`), lỗi (`destructive`), bỏ qua (`muted-foreground`), có nhãn chữ khi hover.
- Node chọn: viền `ring-2 ring-ring`. Node lỗi cấu hình: viền `destructive` + icon cảnh báo + tooltip lý do.
- Cấu hình bước mở trong Sheet phải, không trong popover chật.
- Thanh công cụ nổi: zoom, fit, hoàn tác/làm lại, trạng thái lưu ("Đã lưu · 2 phút trước"), nút "Xuất bản" (primary, duy nhất).

### 9.4 Onboarding & kết nối kênh
- Checklist bắt đầu (3–5 bước: Kết nối kênh → Tạo flow chào → Bật AI → Mời đồng đội → Gửi tin thử) có thanh tiến độ, đóng được, mở lại được từ menu Trợ giúp.
- Màn kết nối kênh: lưới card kênh (logo chính thức + tên + 1 dòng mô tả + trạng thái). Kênh đã kết nối hiện badge success + tên trang/số.
- Luồng nhiều bước (OAuth, xác minh số) có stepper, nút Quay lại, và thông báo rõ khi bị chuyển sang trang bên thứ ba.

### 9.5 Dashboard & thống kê
- Hàng KPI trên cùng: 3–5 thẻ (nhãn `text-sm text-muted-foreground`, số `text-3xl font-semibold tabular-nums`, so sánh kỳ trước bằng mũi tên + % + màu success/destructive + chữ "so với 7 ngày trước").
- Bộ chọn khoảng thời gian luôn ở góc phải header, ghi rõ độ chi tiết (ngày/tuần/tháng) và timezone.
- Biểu đồ theo §3.4; có trạng thái rỗng ("Chưa có dữ liệu trong khoảng này") và lỗi có "Thử lại"; cho phép xuất CSV nếu là dữ liệu vận hành.

### 9.6 Bề mặt hướng khách cuối (webchat widget, shop, trang minigame)
- Dùng `primary` của tenant/workspace; mặc định emerald.
- Ưu tiên mobile: vùng bấm 44px, input 16px, nút CTA rộng toàn chiều ngang ở mobile.
- Gọn hơn app quản trị: ít chữ, ảnh sản phẩm tỉ lệ cố định (`aspect-square`/`aspect-[4/3]`) để không nhảy layout.

---

## 10. Nội dung & giọng văn (UX writing)

- Mọi chuỗi qua `useTranslations()` (invariant 7). Viết bản **tiếng Việt và tiếng Anh** song song; các locale khác theo key.
- Xưng hô với người dùng: **"bạn"**. Sản phẩm không tự xưng ("chúng tôi"/"tôi") trừ email/thư hệ thống.
- Ngắn, chủ động, cụ thể: "Đã gửi tới 1.240 liên hệ" thắng "Broadcast của bạn đã được xử lý thành công".
- **Số đi trước**: "3 kênh mất kết nối", "12 liên hệ mới hôm nay".
- Tên tính năng nhất quán (một khái niệm = một tên): Hộp thư, Flow, AI Agent, Broadcast, Liên hệ, Pipeline, Template, Từ khóa, Trigger. Không dịch "Flow" lúc thành "Luồng" lúc thành "Kịch bản".
- Định dạng theo locale: số `1.240` (vi) / `1,240` (en), tiền `150.000 ₫`, ngày `28/11/2026`, giờ 24h theo timezone người dùng.
- Không đổ lỗi cho người dùng ("Bạn nhập sai") → "Mã OTP chưa đúng — kiểm tra tin nhắn mới nhất và thử lại".
- Không dùng thuật ngữ kỹ thuật trong UI người dùng cuối (webhook payload, 422, null). Đặt chúng trong khu vực "Developer"/API.

---

## 11. Khả năng truy cập (bắt buộc — WCAG 2.2 AA)

- Tương phản: chữ thường ≥ 4.5:1, chữ lớn/icon/viền điều khiển ≥ 3:1 — ở **cả light và dark**, và cho mọi theme tenant.
- Toàn bộ thao tác làm được bằng bàn phím; kéo-thả (flow, pipeline, sắp xếp) có cách thay thế (menu "Di chuyển tới…", nút lên/xuống).
- Ảnh có `alt` mô tả; ảnh trang trí `alt=""`.
- Form: `label` gắn `htmlFor`; lỗi dùng `aria-describedby` + `role="alert"`.
- Không truyền thông tin chỉ bằng màu.
- Hỗ trợ RTL (ar, he): dùng thuộc tính logic (`ms-*`, `me-*`, `ps-*`, `start-*`) thay `ml-*`/`left-*`; icon có hướng (mũi tên, chevron) lật theo `dir`.
- Hỗ trợ phóng chữ 200% không vỡ layout; không khóa zoom.

---

## 12. Checklist trước khi merge UI

- [ ] Minimal (§1.1): không bóng trên phần tử trong trang, không card lồng card, màu chỉ khi có nghĩa, icon đơn sắc.
- [ ] Chỉ dùng token ngữ nghĩa; không hex, không `text-emerald-*`/`bg-amber-*`/`text-gray-*` trong component.
- [ ] Đúng ở light + dark + ít nhất một theme tenant khác emerald (VD `theme-blue`).
- [ ] Một nút primary mỗi màn hình/dialog; nhãn là động từ cụ thể.
- [ ] Icon Lucide, có `aria-label` nếu không có chữ; không emoji làm icon.
- [ ] Có đủ trạng thái: loading (skeleton), empty, error (có "Thử lại"), disabled, thành công.
- [ ] Mobile 375px: không cuộn ngang, vùng bấm ≥ 44px, input 16px, tôn trọng safe area.
- [ ] Bàn phím: Tab đúng thứ tự, focus ring thấy rõ, Esc đóng modal.
- [ ] Chuỗi qua i18n; số/ngày/tiền theo locale; RTL không vỡ.
- [ ] Animation ≤ 250ms, chỉ opacity/transform, tắt được với reduced-motion.
- [ ] Hành động phá hủy có xác nhận; hành động hàng loạt có hoàn tác nếu khả thi.
- [ ] Nội dung AI có nhãn `Sparkles · AI` và sửa được trước khi gửi.

---

## 13. Khoảng cách giữa hiện trạng và chuẩn (cần làm)

Kiểm tra ngày 2026-11-28. **Đã làm:** mục 1 (`:root`/`.dark` = emerald + slate, kèm chart theo §3.4 cho theme mặc định), mục 3 (thêm token `success`/`warning`/`info`; `Alert` variant `warning` đã dùng token), mục 4. Còn lại: 2 (neutral trong các `.theme-*`), 5 (hex thô), 7 (chart trong các `.theme-*`), và thay dần class màu thô của mục 3.

| # | Hiện trạng | Chuẩn | Nơi sửa |
|---|---|---|---|
| 1 | `:root` `--primary` là **xanh dương** (hue 264) → workspace không chọn theme hiển thị màu khác logo | `:root` = emerald như `.theme-emerald`, dark primary `#34D399` + chữ `#022C22` | `packages/ui/src/styles/default.css` |
| 2 | Neutral là zinc/neutral (hue 285 / 0) | Slate (khớp logo `#0F172A`/`#F8FAFC`) | `default.css`, `.theme-*` trong `themes.css` |
| 3 | Chưa có token `success`/`warning`/`info` → nhiều class thô (`text-amber-700` ×46, `text-emerald-700` ×24, `bg-amber-50`, `bg-emerald-500`…) | Thêm `--success`, `--warning`, `--info` (+ `-foreground`) vào `@theme inline`, `:root`, `.dark`; thay dần class thô | `default.css`, rồi các feature |
| 4 | `.dark .theme-emerald` giữ primary `0.508` với chữ trắng — tối trên nền tối | Dark primary dùng bậc 400 | `themes.css` |
| 5 | ~174 mã hex trong `.tsx` của builder | Thay bằng token (trừ logo kênh, email template, nội dung người dùng) | `apps/builder/src/**` |
| 6 | ~~Font~~ — giữ font hệ thống (xem §4) | Không cần làm | — |
| 7 | Chart mặc định toàn sắc xanh dương (khó phân biệt series) | Bảng §3.4 | `default.css`, `themes.css` |
| 8 | ~~Primitive có `shadow-xs`/`shadow-sm` trên nút, input, select, card, tab…~~ — **đã bỏ** | §5.5 | `packages/ui/src/components/ui/*` |
| 9 | ~27 chỗ `shadow-xs` trong code builder; badge/card tự viết còn viền màu, card lồng card | §1.1, §5.5 | `apps/builder/src/**` — làm dần khi đụng tới |

Thứ tự tiếp theo đề xuất: 2 → 7 → 5 → 9 (việc 5 làm dần theo từng feature khi đụng tới).
