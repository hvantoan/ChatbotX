# Thương mại, web shop và đồng bộ cửa hàng

Trang này mô tả cách InboxOS đưa sản phẩm ra web shop, nhận giỏ hàng, tạo đơn, thu tiền, thông báo cho khách và phát sự kiện; đồng thời cách một cửa hàng Shopify hoặc WooCommerce được phản chiếu về. Đây là bản đồ luồng: quy tắc chi tiết nằm ở [ecommerce.md](../../ecommerce.md), [shopify.md](../../shopify.md), [woocommerce.md](../../woocommerce.md) và [product-messages.md](../../product-messages.md).

## Tóm tắt

- **Danh mục và product messages.** Sản phẩm, biến thể, category, vendor, tồn kho và mã giảm giá nằm trong các bảng của workspace; giá tính bằng đơn vị chính của `EcommerceSettings.payments.currency` qua `@inboxos.io/utils/money`. Flow gửi sản phẩm (`sendProducts`) và collection/catalog chỉ lưu id InboxOS; sản phẩm được resolve tại thời điểm gửi, trước khi tạo `Message`, rồi mới chuyển cho integration. Tìm sản phẩm theo tin nhắn là một nhánh của automated response, chạy sau Keyword và trước global router/AI.
- **Web shop và giỏ hàng.** `/shop/<workspaceId>` là route công khai, mọi trang cần `?token=` (shop token: customer 7 ngày, preview 1 ngày). Preview đi qua cùng trải nghiệm nhưng không đặt được đơn; giỏ preview nằm trong cookie. Giỏ của khách là bảng `Cart` (một dòng mỗi contact), chỉ lưu `productId`, `variantId`, `quantity`, `discountCode`; giá luôn được tính lại khi hiển thị và khi đặt.
- **Một đường tạo đơn.** `orderService.place` là đường duy nhất cho đơn dựng từ product id (`source` = `webshop`, `api`, `manual`). Trong một transaction, nó đọc settings, nạp sản phẩm của workspace, tính giá và mã giảm giá, kiểm tra minimum order và minimum của vendor, khóa tồn kho, cấp số đơn rồi ghi `Order`, `OrderItem`, `OrderStatusHistory`; `onPlaced` của web shop trừ đúng các dòng đã đặt khỏi `Cart`. Lỗi ở bất kỳ bước nào cuộn lại toàn bộ, kể cả số đơn.
- **Thanh toán.** Đơn COD được thông báo ngay khi đặt. Đơn Stripe/PayPal bắt đầu ở `pending` + `unpaid`, có `paymentExpiresAt` 30 phút và chưa thông báo gì cho tới khi tiền về. `orderPaymentService.startCheckout` mở trang thanh toán; tiền chỉ được ghi nhận qua một đường `syncAttempt` (trang quay lại, webhook hoặc cron hết hạn), trong đó provider được hỏi lại và số tiền được so tới đơn vị nhỏ nhất; tiền sai hoặc đến cho đơn không còn chờ được hoàn lại. Cron `expireUnpaidOrders` huỷ đơn quá hạn, trả tồn kho và mã giảm giá.
- **Vòng đời và thông báo.** `ORDER_STATUS_TRANSITIONS` là nguồn duy nhất cho phép chuyển trạng thái; `orderService.afterStatusChange`, `announcePlaced` và `afterPaid` gắn mọi tác dụng phụ: tin nhắn cho khách, push `notifyNewOrder`, flow xác nhận/checkout, sự kiện trigger và webhook (`newOrder`, `orderAccepted`, `orderShipped`, `orderConcluded`, `orderCancelled`, `orderPaid`, `orderRefunded`, `productOrdered`).
- **WhatsApp cart và giỏ bỏ quên.** Giỏ gửi từ catalog WhatsApp không tự thành đơn: nó phát `shoppingCartSent`, rồi `replyToInboundCart` thay `Cart` của contact bằng các item khớp và trả tin tổng kết kèm nút CHECK OUT. Giỏ bỏ quên được cron `scanAbandonedCarts` quét mỗi phút; `claimAbandoned` giữ một lần nhắc cho mỗi lần bỏ giỏ, phát `cartAbandoned` và chạy flow đã cấu hình.
- **Cửa hàng ngoài.** `EcommerceSettings.storeSource` (`chatbotx` mặc định, `shopify`, `woocommerce`) chọn nguồn catalog và đơn. Kết nối Shopify hoặc WooCommerce sẽ đăng ký webhook, lưu credential mã hóa và xếp full sync (sản phẩm, biến thể, tồn kho, mã giảm giá/coupon, đơn 60 ngày); dòng mirror là read-only (`externalStoreManaged`, 409). Checkout trên cửa hàng ngoài đi qua `webCheckout` hoặc `inApp` tùy `checkout.externalCheckoutMethod`.
- **Điểm bàn giao.** Sự kiện thương mại đi vào trigger engine và webhook ra ([trigger và webhook](triggers-and-webhooks.md)); các flow do cửa hàng khởi chạy (`checkoutMode: flow`, `orderConfirmationMode: flow`, `abandonedCartFlowId`) thuộc [thực thi flow](flow-runtime.md); tin nhắn cho khách và push đi theo đường gửi chung ([gửi ra và chiến dịch](outbound-campaigns.md)). Trang này không đi sâu vào trigger engine, flow runtime, gửi tin hay AI.

## Thành phần tham gia

| Thành phần | Vai trò | Nguồn |
| --- | --- | --- |
| Trang web shop | `/shop/[workspaceId]` (catalog, sản phẩm, giỏ, danh mục, đơn của khách); xác thực bằng shop token | `apps/builder/src/app/shop/`, `apps/builder/src/features/webshop/lib/shop-session.ts`, `packages/encryption/src/shop-token.ts` |
| Server action web shop | Thêm/sửa giỏ, áp/xóa mã giảm giá, checkout, mở lại trang thanh toán, chấm điểm đơn; giới hạn tần suất và trả mã lỗi | `apps/builder/src/features/webshop/actions/webshop.action.ts`, `apps/builder/src/features/webshop/lib/shop-action.ts` |
| Builder backoffice | Trang và API quản trị đơn, sản phẩm, category, vendor, mã giảm giá, cài đặt cửa hàng, nhà cung cấp thanh toán, Shopify, WooCommerce, analytics | `apps/builder/src/features/orders/`, `apps/builder/src/features/products/`, `apps/builder/src/features/discount-codes/`, `apps/builder/src/features/ecommerce-settings/`, `apps/builder/src/features/payment-providers/`, `apps/builder/src/features/shopify/`, `apps/builder/src/features/woocommerce/`, `apps/builder/src/features/ecommerce-analytics/` |
| Public API (scope `ecommerce`) | `/v1/orders`, `/v1/products`, `/v1/carts/{identifier}`, `/v1/webshop/link`, `/v1/discount-codes`, `/v1/ecommerce/settings`, `/v1/payment-providers`, `/v1/shopify`, `/v1/woocommerce`, `/v1/open-hours`, `/v1/ecommerce/analytics` | `apps/builder/src/features/orders/api/public.ts`, `apps/builder/src/features/webshop/api/public.ts`, `apps/builder/src/features/products/api/public.ts`, `apps/builder/src/features/shopify/api/public.ts`, `apps/builder/src/features/woocommerce/api/public.ts` |
| `orderService` | Tạo đơn (`place`), báo giá (`quote`), chuyển trạng thái (`transition`), đồng bộ đơn ngoài (`syncExternal`), phát sự kiện và thông báo (`afterStatusChange`, `announcePlaced`, `afterPaid`) | `packages/business/src/order/service.ts`, `packages/business/src/order/customer-messages.ts` |
| `orderPaymentService` | Mở trang thanh toán, đối soát với provider (`syncAttempt`), xử lý webhook, hết hạn, hoàn tiền khi huỷ/xoá | `packages/business/src/order-payment/service.ts`, `packages/business/src/order-payment/settle.ts`, `packages/business/src/order-payment/webhooks.ts` |
| `webshopService` | Giỏ, báo giá, mã giảm giá trên giỏ, checkout, preview, giỏ bỏ quên, trả lời giỏ WhatsApp, tìm sản phẩm và collection | `packages/business/src/webshop/service.ts`, `packages/business/src/webshop/product-search.ts`, `packages/business/src/webshop/collection.ts` |
| Catalog và product messages | Product/variant/category/vendor, product messages, Meta Catalog | `packages/business/src/product/service.ts`, `packages/business/src/product-message/service.ts`, `packages/business/src/meta-catalog/operation.service.ts` |
| Giảm giá và cài đặt cửa hàng | Tính giá mã giảm giá, redeem/release; settings, store source, tiền tệ | `packages/business/src/discount-code/pricing.ts`, `packages/business/src/discount-code/service.ts`, `packages/business/src/ecommerce-settings/service.ts`, `packages/business/src/ecommerce-settings/store-source.ts` |
| Nhà cung cấp thanh toán | Kết nối Stripe Connect, Stripe key hoặc PayPal; lưu secret mã hóa; tải gateway | `packages/business/src/payment-provider/service.ts`, `packages/payments/` |
| Đồng bộ cửa hàng ngoài | Kết nối, sync, webhook, mapping, checkout và khóa read-only cho Shopify/WooCommerce | `packages/business/src/shopify/`, `packages/business/src/woocommerce/`, `packages/business/src/external-store/` |
| `integration` worker | `replyToInboundCart`, `confirmOrderPayment`, `shopifySync`/`shopifyWebhook`, `woocommerceSync`/`woocommerceWebhook`; nhận cart/provider webhook | `apps/worker/src/integration/handlers/reply-to-inbound-cart.ts`, `apps/worker/src/integration/handlers/confirm-order-payment.ts`, `apps/worker/src/integration/handlers/shopify/index.ts`, `apps/worker/src/integration/handlers/woocommerce/index.ts`, `apps/worker/src/integration/handlers/inbound-commerce.ts` |
| `schedule` worker | `scanAbandonedCarts`, `expireUnpaidOrders`, `reconcileMetaCatalogSyncs` | `apps/worker/src/schedule/handlers/scan-abandoned-carts.ts`, `apps/worker/src/schedule/handlers/expire-unpaid-orders.ts`, `apps/worker/src/schedule/handlers/reconcile-meta-catalog-syncs.ts`, `apps/worker/src/schedule/handlers/register-schedules.ts` |
| `chat` và `notification` worker | Gửi tin tổng kết giỏ, flow xác nhận/checkout qua `sendFlowMessage`; push đơn mới | `apps/worker/src/chat/handlers/send-flow-step.ts`, `apps/worker/src/notification/handlers/notify-new-order.ts` |
| Event và webhook | Phát sự kiện thương mại cho trigger engine và webhook ra; payload snake_case | `packages/events/src/event-dispatcher.ts`, `packages/events/src/event-type-registry.ts`, `apps/worker/src/webhook/services/webhook-payload.builder.ts` |
| Database | Bảng catalog, giỏ, đơn, thanh toán, cấu hình, integration | `packages/database/src/schema/order.ts`, `packages/database/src/schema/cart.ts`, `packages/database/src/schema/ecommerce-payment.ts`, `packages/database/src/schema/ecommerce-settings.ts`, `packages/database/src/schema/discount-code.ts`, `packages/database/src/schema/integration-shopify.ts`, `packages/database/src/schema/integration-woocommerce.ts` |

## Luồng chính

### 1. Danh mục sản phẩm, product messages và tìm sản phẩm theo tin nhắn

```mermaid
flowchart LR
  CAT["Product, ProductVariant, category, vendor"] --> MC["Liên kết Meta Catalog (MetaCatalogItem)"]
  MC --> SP["sendProducts: prepareOutgoing"]
  FLOW["Flow step sendProducts, sendCollection, sendViewCatalog"] --> SP
  API["Inbox composer, contacts.sendMessage, messages.create"] --> SP
  SP --> MSG["Message + contentAttributes.product_message"]
  MSG --> INT["Integration gửi payload theo kênh"]
  TXT["Tin nhắn vào nhắc tên sản phẩm"] --> SR["searchProductsByMessage"]
  SR --> REPLY["Collection cho Messenger, hoặc tên kèm nút mở sản phẩm"]
```

1. **Dữ liệu danh mục.** `Product` mang giá, giảm giá %, thuế %, `inventoryPolicy`, `inventoryQuantity`, `allowOutOfStockPurchase`, `status`, `productUrl`, ảnh, `vendorId`, category/sub-category, `source` và `externalId`; `ProductVariant` giữ các lựa chọn và giá biến thể; `ProductCategory` có `isVisible`, `rank`, ảnh; `Vendor` có `discountPercent`, `minimumOrderValue`, `isActive`, `openHoursId`; `ProductAddon` là add-on (chưa dùng trong web shop). Web shop chỉ hiển thị sản phẩm `active`, không phải add-on only, có category/sub-category visible và vendor active; tìm kiếm chỉ tìm sản phẩm searchable. Mọi phép tính đi qua `@inboxos.io/utils/money` (`computeLinePrice`, `percentOf`, `sumMoney`, `roundMoney`); mỗi phần của dòng được làm tròn một lần theo số chữ số của tiền tệ.
2. **Sản phẩm gửi được.** Một sản phẩm gửi được khi `active`, thuộc workspace và đang được liên kết trong Meta Catalog hiện tại (`MetaCatalogItem` của `catalogId` đang chọn). Sản phẩm có biến thể không được sync lên Meta nên không gửi được; picker, public API và đường gửi dùng chung một scope truy vấn.
3. **Gửi `sendProducts`.** Step lưu `sections[].productIds`; worker `send-flow-step` gọi `productMessageService.prepareOutgoing` với `onMissing: "drop"` trước khi tạo `Message`. Sản phẩm không còn gửi được bị loại, message đi với phần còn lại và một dòng ErrorLog liệt kê id bị loại (không ghi cho broadcast/sequence); nếu còn quá ít để đủ display thì step thất bại và không có message. Inbox composer, `contacts.sendMessage` và `messages.create` dùng cùng `prepareOutgoing` với `onMissing: "reject"`: thiếu sản phẩm thì từ chối `productsNotSendable` (422), không cắt bớt. Message lưu snapshot trong `contentAttributes.product_message`; integration chuyển sang payload kênh (WhatsApp: `product`, `product_list`, `carousel`). Refusal khác là 422 `productMessageUnresolvable` kèm `data.reason` (`channelUnsupported`, `catalogNotConnected`, `noProductsSendable`, `productsNotSendable`). Đây là service message nên cần cửa sổ 24 giờ; ngoài cửa sổ, row vẫn được tạo và gửi lỗi như một tin text.
4. **Collection và catalog.** `sendCollection` (Messenger) nhận `automated` (lọc theo tên/category/sub-category/vendor tại thời điểm gửi) hoặc `manual` (tối đa 10 sản phẩm chọn sẵn); worker dựng card trước lượt thay biến liên hệ, nên `{{shop_token}}` trong link được ký cho đúng contact; collection rỗng bị bỏ qua, không gửi rỗng. `sendViewCatalog` là step riêng để mở toàn catalog. Chi tiết ở [product-messages.md](../../product-messages.md).
5. **Tìm sản phẩm theo tin nhắn.** Khi `general.searchProducts` bật, automated response gọi `buildProductSearchReply` sau Keyword và trước global router, AI agent và default reply. Matching so theo từ (không khớp giữa từ), không phân biệt hoa thường; từ khách gõ có dấu phải khớp dấu, còn từ không dấu khớp được cả có/không dấu (kể cả `đ`/`d`). Tin nhắn phải dài tối thiểu 3 ký tự; nó khớp khi chứa trọn tên một sản phẩm, hoặc khi chính nó là một phần tên sản phẩm và dài tối thiểu 4 ký tự. Việc tìm diễn ra trên 2.000 tên sản phẩm searchable đầu tiên (cache 60 giây), trả tối đa 10 sản phẩm, tên khớp chính xác lên đầu. Messenger nhận product collection; kênh khác nhận tên và nút mở sản phẩm (một sản phẩm là trang sản phẩm, nhiều sản phẩm là danh sách `?products=`), không tìm cả câu. Tìm lỗi thì rơi xuống trả lời thường. Nhánh này là một phần của [tiếp nhận tin nhắn](inbound-messages.md) và [AI trả lời](ai-replies.md).
6. **Meta Catalog.** Một workspace có một connection Meta Catalog và một catalog đang chọn; `MetaCatalogItem` là cầu nối giữa sản phẩm InboxOS và retailer id của Meta. Các thao tác `products.getMetaCatalog`, `products.createMetaCatalog`, `products.selectMetaCatalog`, `products.syncMetaCatalog`, `products.searchMetaCatalogItems`, `products.disconnectMetaCatalog` là public API. Push/import chạy trên hàng đợi `default` (`submitMetaCatalogSync`, `checkMetaCatalogSync`, `importMetaCatalogProducts`); cron `reconcileMetaCatalogSyncs` mỗi phút thêm lại job cho các push run bị treo (stale sau 2 phút).

### 2. Web shop và checkout

```mermaid
sequenceDiagram
  autonumber
  actor KH as Khách
  participant SHOP as Trang /shop (Builder)
  participant WS as webshopService
  participant OS as orderService
  participant DB as PostgreSQL
  participant PAY as orderPaymentService
  participant Q as Hàng đợi notification, trigger, webhook, chat

  KH->>SHOP: Mở /shop/workspaceId?token=... và thêm sản phẩm vào giỏ
  SHOP->>WS: addToCart / setCartQuantity / applyDiscountCode
  WS->>DB: Ghi Cart (items, discountCode, lastActivityAt) dưới khóa dòng giỏ
  WS-->>Q: productAddedToCart và categoryAddedToCart, hoặc productRemovedFromCart
  KH->>SHOP: Bấm Place order
  SHOP->>WS: checkout(shopper, form)
  WS->>WS: orderingState, assertCheckoutForm, tách dòng còn đặt được
  WS->>OS: place(source webshop, paymentMethod, discountCode)
  OS->>DB: Một transaction: priceDraft, minimum order, khóa stock, cấp số đơn, ghi Order, OrderItem, OrderStatusHistory
  OS->>DB: onPlaced: trừ dòng đã đặt khỏi Cart, xóa mã đã dùng
  OS-->>WS: Order
  alt Thanh toán COD
    WS-->>KH: Mở trang đơn hàng
  else Stripe hoặc PayPal
    WS->>PAY: startCheckout(orderId)
    PAY-->>WS: paymentUrl
    WS-->>KH: Chuyển sang trang thanh toán
  end
  Note over OS,Q: Sau khi transaction commit
  alt Đơn COD hoặc đơn có tổng tiền bằng 0
    OS->>Q: announcePlaced: notifyNewOrder, newOrder + productOrdered, xác nhận cho khách, checkout flow
  else Đơn chờ thanh toán online
    OS->>OS: Chưa thông báo cho tới khi thanh toán xong
  end
```

1. **Token và phiên.** `/shop/<workspaceId>` nằm trong `PUBLIC_ROUTES`; mọi trang cần token trong query (`?token=`; khi quay lại từ trang thanh toán, `shop-page.ts` đọc cả `shopToken` vì PayPal gắn tham số `token` của riêng nó), một shop token AES-GCM (`packages/encryption/src/shop-token.ts`, AAD `shop-token`): mode `customer` gồm `workspaceId`, `contactId`, `contactInboxId`, `conversationId`, sống 7 ngày; mode `preview` chỉ có `workspaceId`, sống 1 ngày. Token sai workspace, giả mạo, hết hạn hoặc `{{shop_token}}` chưa được thay sẽ hiện trang "link không dùng được". Giỏ và đơn luôn thuộc contact trong token, không lấy từ URL. Link shop đưa vào flow, broadcast hoặc sequence mang system field `{{shop_token}}` và được ký cho từng người nhận lúc gửi; `webshop.getLink` trả `url` cho một contact và `buttonUrl` chứa `{{shop_token}}` cho nút bot. Trang shop hiển thị theo ngôn ngữ của workspace, không theo locale của người xem.
2. **Duyệt catalog và giỏ.** Trang chủ, trang sản phẩm, danh mục và tìm kiếm dùng `getStorefront`, `listProducts`, `getProduct`; `/products/<id>` có biến thể, số lượng và nút theo `productButtons`; `checkoutMode: productPage` đổi nút Buy thành mở `productUrl`. `changeCart` khóa dòng giỏ (`lockOrCreate`), áp thay đổi, giới hạn số dòng, và chỉ cho một dòng tăng nếu sản phẩm còn bán được; giảm luôn được. Preview dùng cookie `preview-cart.ts` (tối đa 30 dòng, 1 ngày) qua `getPreviewCart`/`changePreviewCart`; không ghi `Cart`, không phát cart event, không nạp Facebook Pixel.
3. **Giá, mã giảm giá và dòng không đặt được.** Trang giỏ gọi `orderService.quote` — cùng hàm định giá với đặt đơn nhưng không khóa tồn kho hay ghi gì; dòng không đặt được (inactive, vendor tắt, biến thể mất) được trả trong `unavailable` thay vì làm hỏng cả báo giá. `applyDiscountCode` chỉ lưu mã vào `Cart` khi mã dùng được; `quote` trả `discountError` để trang dịch lý do; `availableDiscounts` liệt kê tối đa 20 mã đang bật, đã bắt đầu và phù hợp giỏ, kèm `status` (`available`, `expired`, `usedUp`, `notEligible`); không nhập mã thì mã tự động giảm nhiều nhất được áp. Quy tắc loại mã, minimum, phạm vi, khách hàng cụ thể và đếm lượt nằm ở [ecommerce.md — Discount codes](../../ecommerce.md#discount-codes-coupons); phần tính giá thuần ở [pricing.ts](../../../packages/business/src/discount-code/pricing.ts).
4. **Kiểm tra trước khi đặt.** `webshopService.checkout` kiểm tra: store đang nhận đơn (`orderingAvailable` và workspace không bị đóng băng); `checkoutMode: externalLink` không nhận đơn trên trang tích hợp; giỏ còn dòng đặt được; giờ mở cửa của store và của mọi vendor trong giỏ (`orderingState`); các trường người mua bắt buộc; địa chỉ và quốc gia giao hàng nằm trong `shippingCountries`; `shippingType` mà store hỗ trợ. Chỉ dòng còn đặt được vào đơn; dòng không đặt được ở lại giỏ.
5. **Tạo đơn.** `orderService.place` (`source: "webshop"`, actor `contact`, `paymentMethod` mặc định `cod`) chạy một transaction: `priceDraft` (đọc settings, nạp sản phẩm active của workspace, giá theo variant, giảm giá sản phẩm, giảm giá vendor, thuế, phí giao, phí dịch vụ, mã giảm giá), kiểm tra minimum order (bỏ qua cho `manual`) và minimum của vendor, chọn trạng thái thanh toán (`resolvePayment`), `takeStock` (khóa sản phẩm theo `id` tăng dần bằng `FOR UPDATE`, từ chối `orderOutOfStock` nếu thiếu và không cho mua quá tồn, không bao giờ trừ dưới 0), cấp số đơn bằng `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` trên `EcommerceOrderCounter`, rồi chèn `Order`, `OrderItem` (sao chép tên, variant, SKU, ảnh, vendor, giá — đơn đã đặt không đổi theo catalog) và `OrderStatusHistory`. `onPlaced` của web shop khóa lại `Cart`, trừ đúng các dòng đã đặt (`subtractOrderedLines`) và xóa mã đã dùng; nếu giỏ không còn đủ các dòng đã đặt (do lần submit trước hoặc tab khác đã lấy) thì đơn bị rollback, còn dòng thêm vào trong lúc đó được giữ — nhờ vậy double submit không tạo hai đơn.
6. **Thanh toán trực tuyến và undo.** COD trả về đơn ngay. Stripe/PayPal: sau khi đơn được tạo, `orderPaymentService.startCheckout` mở trang provider; nếu không mở được trang, `undoUnpayableOrder` huỷ đơn (trả tồn kho và mã), đưa các dòng trở lại giỏ và trả lại mã để khách chọn cách khác. Đơn có tổng tiền bằng 0 được coi là đã trả ngay. Cách gọi `place` khác hiện có là public API `orders.create` (`source: "api"`, actor token); `manual` có trong enum nguồn và được miễn minimum order.
7. **Tác dụng phụ sau commit.** `afterStatusChange({ from: null })` gọi `announcePlaced` nếu đơn không chờ thanh toán: xếp `notifyNewOrder` (jobId `new-order-<orderId>`), phát `newOrder` + `productOrdered`, gửi xác nhận theo `orderConfirmationMode` (`default` tin dựng sẵn, `flow` chạy `orderConfirmationFlowId` với jobId `order-confirmation-flow-<orderId>`, `none` không gửi) và chạy flow checkout nếu `checkoutMode: flow` (chỉ đơn `webshop` có hội thoại; jobId `webshop-checkout-flow-<orderId>`). Đơn chờ thanh toán online chỉ đi qua các bước này khi tiền về (`afterPaid`), sau `orderPaid`.
8. **Trang đơn của khách.** `/shop/<ws>/orders/<id>` chỉ mở đơn của chính contact trong token (đơn của contact khác là không tìm thấy), hiện trạng thái và tổng tiền. `payCustomerOrder` mở lại trang thanh toán (`startCheckout`); `refreshCustomerOrderPayment` gọi `syncOrder` khi khách quay lại từ trang provider; khách chấm 1–5 sao và bình luận khi đơn `concluded` và `allowRateOrders` bật.

### 3. Vòng đời đơn hàng, thanh toán và thông báo

```mermaid
stateDiagram-v2
  state "pending (chờ xử lý)" as pending
  state "accepted (đã nhận)" as accepted
  state "shipped (đang giao)" as shipped
  state "concluded (hoàn tất)" as concluded
  state "cancelled (đã huỷ)" as cancelled

  [*] --> pending: place
  [*] --> accepted: syncExternal
  [*] --> shipped: syncExternal
  [*] --> concluded: syncExternal
  [*] --> cancelled: syncExternal
  pending --> accepted: accept (đơn COD hoặc đơn online đã thanh toán)
  pending --> cancelled: cancel, hoặc cron huỷ khi hết hạn thanh toán
  accepted --> shipped: ship
  accepted --> concluded: conclude
  accepted --> cancelled: cancel
  shipped --> concluded: conclude
  shipped --> cancelled: cancel
  concluded --> [*]
  cancelled --> [*]
  note right of pending
    place luôn tạo đơn ở pending.
    Đơn mirror (syncExternal) có thể vào thẳng
    accepted, shipped, concluded hoặc cancelled
    theo trạng thái của store.
  end note
```

```mermaid
flowchart TD
  P["orderService.place với paymentMethod stripe hoặc paypal"] --> O["Order pending, unpaid, paymentExpiresAt = now + 30 phút"]
  O --> S["startCheckout: ghi OrderPayment open và mở trang provider"]
  S --> R["Khách quay lại trang đơn: syncOrder"]
  S --> W["Webhook provider: xác minh chữ ký, xếp job confirmOrderPayment"]
  S --> E["expireUnpaidOrders mỗi phút sau deadline"]
  R --> Y["syncAttempt: khóa Order rồi OrderPayment, hỏi lại provider"]
  W --> Y
  E --> Y
  Y --> C{"Provider báo đã thanh toán?"}
  C -->|"chưa: open, processing hoặc closed"| N["Giữ nguyên; trang đã đóng thì OrderPayment thành expired"]
  C -->|"đúng số tiền và currency, đơn còn chờ"| M["markPaid + afterPaid: orderPaid rồi announcePlaced"]
  C -->|"sai tiền, hoặc đơn đã huỷ, đã trả, đã xoá"| F["refundAttempt với khóa refund-orderPaymentId"]
  E -->|"vẫn chờ sau deadline"| K["cancel với reason paymentExpired: đóng trang, trả stock và mã"]
  K -->|"trang vừa được trả tiền"| Y
```

1. **Chuyển trạng thái.** `ORDER_STATUS_TRANSITIONS` trong `packages/database/src/partials/ecommerce.ts` cho phép `pending → accepted | cancelled`, `accepted → shipped | concluded | cancelled`, `shipped → concluded | cancelled`; `concluded` và `cancelled` là cuối. `orderService.transition` khóa dòng đơn, kiểm tra cặp chuyển hợp lệ rồi cập nhật có điều kiện `WHERE status IN (allowed)`; hai lệnh chuyển đồng thời chỉ một lệnh thắng, lệnh kia nhận `orderInvalidStatusTransition` (409). Mỗi lần chuyển ghi một dòng `OrderStatusHistory` với actor (`user`, `apiToken`, `system`, `contact`) và ghi chú tùy chọn.
2. **Ràng buộc theo trạng thái và thanh toán.** Đơn online còn `unpaid` không được `accept` (`orderAwaitingPayment`). Hoàn tất đơn COD đánh dấu `paymentStatus: paid`. Huỷ đơn hoàn lại tồn kho và trả lượt mã giảm giá; xoá đơn chưa hoàn tất/chưa huỷ cũng trả tồn kho. Đơn online đang mở mà đã trả tiền không được xoá (`orderPaidOnline`) — phải huỷ để hoàn tiền; huỷ đơn online đã trả sẽ hoàn tiền trước (`settlePaymentsForCancel`), nếu provider hoàn tiền lỗi thì huỷ bị từ chối (`orderRefundFailed`). Đơn mirror từ cửa hàng ngoài không chuyển trạng thái hay xoá được ở đây (`externalStoreManaged`).
3. **Thông báo cho khách.** `afterStatusChange` là nơi duy nhất gắn tác dụng phụ sau khi đơn được tạo hoặc chuyển. Đơn mới: xác nhận theo `orderConfirmationMode`, `notifyNewOrder` cho thành viên bật **New order**, phát `newOrder`/`productOrdered`, và flow checkout nếu cấu hình. Lần chuyển trạng thái: gửi tin "trạng thái đơn đã cập nhật" khi bật `notifyOnCartStatusChange`, luôn gửi khi huỷ hoặc hoàn tất, và luôn gửi khi thành viên nhập `message`; `message` cũng được lưu làm lý do huỷ. Tin cho khách viết theo ngôn ngữ workspace; gửi lỗi (ví dụ ngoài cửa sổ 24 giờ của WhatsApp) chỉ được log, đơn vẫn giữ nguyên.
4. **Phát sự kiện và webhook.** `announceOrderEvents` dựng metadata đơn (số đơn, trạng thái, nguồn, tổng tiền, tiền tệ, mã giảm giá, kênh, hội thoại, danh sách sản phẩm kèm category) rồi phát qua `packages/events`: `newOrder` khi đơn được thông báo (đơn online là sau khi đã trả tiền), `orderAccepted`, `orderShipped`, `orderConcluded`, `orderCancelled` theo trạng thái mới (`ORDER_STATUS_EVENTS`), `orderPaid` từ `afterPaid` (hoặc khi đơn mirror chuyển sang đã trả), `orderRefunded` khi huỷ có hoàn tiền, `productOrdered` một lần khi đơn được thông báo. Với đơn mirror được tạo thẳng ở trạng thái sau `pending`, `syncExternal` thông báo như đơn mới (`newOrder`) rồi mới phát sự kiện của trạng thái hiện tại. Sự kiện chỉ phát cho đơn gắn contact. Đơn online chưa từng được trả tiền mà bị huỷ thì không phát `orderCancelled` và không gửi thông báo; khi cron huỷ vì hết hạn, khách chỉ nhận một dòng giải thích lý do.
5. **Kết nối nhà cung cấp thanh toán.** Store tự kết nối tài khoản Stripe hoặc PayPal của mình trong **Settings → Integrations**; tiền về thẳng tài khoản store. Stripe Connect dùng OAuth (`ca_…`, `scope=read_write`, state một lần trong Redis, callback `/integrations/stripe/callback`) và mọi lệnh sau đó gửi kèm `Stripe-Account: acct_…`; Stripe key dùng `sk_…`/`rk_…` (từ chối `pk_…`) và tạo webhook trên chính tài khoản store; PayPal dùng Client ID/Secret và tạo webhook trên app. Secret được mã hóa (AAD `ecommerce-payment:<workspaceId>:<provider>`). Stripe Connect và PayPal chỉ kết nối được trong UI bởi super admin; Stripe key còn có public API `paymentProviders.connectStripeKey`. Store chỉ được chọn phương thức đã kết nối; PayPal chỉ nhận một số tiền tệ (`PAYPAL_SUPPORTED_CURRENCIES`, không có VND). Chi tiết và các giới hạn ở [ecommerce.md — Online payments](../../ecommerce.md#online-payments-stripe-paypal).
6. **Các đường vào xác nhận thanh toán.** Sau khi `startCheckout` mở trang, tiền có thể được ghi nhận từ ba nơi: khách quay lại trang đơn (`webshopService.refreshCustomerOrderPayment` → `syncOrder`), webhook provider (route xác minh chữ ký rồi xếp `confirmOrderPayment`, jobId `order-payment-event-<provider>-<eventId>`), hoặc cron `expireUnpaidOrders` đọc lại trước khi huỷ. Cả ba gọi `syncAttempt`, khóa đơn rồi khóa attempt, hỏi lại provider và áp kết quả. `OrderPayment` đi `open → paid | expired | refunded`; một đơn có thể có nhiều lần thử (mỗi trang mở thêm là một `OrderPayment`, trang còn hạn được dùng lại), nhưng lần trả tiền đầu tiên thắng — tiền của trang khác được hoàn.
7. **Hết hạn và hoàn tiền.** `expireUnpaidOrders` chạy mỗi phút (giây thứ 2, distributed lock 55 giây): lấy đơn quá `paymentExpiresAt`, thử đối soát; nếu vẫn chờ thì huỷ với `reason: paymentExpired`, đóng trang Stripe trước. Nếu trang vừa được trả đúng lúc huỷ, `LatePaymentArrivedError` dừng việc huỷ — đơn được đọc lại, giữ và đánh dấu đã trả (`settleLatePayment`). Provider không trả lời hoặc owner bị chặn thì dời deadline để không chặn cả lô; thanh toán còn `processing` được xem lại sau 60 phút. Cùng lúc, các `OrderPayment` còn `open` quá hạn trang 15 phút được đọc lại một lần (`settleStaleAttempt`): tiền đến cho đơn không còn chờ thì hoàn lại; trang đã đóng hoặc còn mở mà không thể thu (ví dụ một lệnh PayPal chưa được capture) được đánh dấu `expired`; lần nào còn `processing` thì hẹn lần sau.
8. **Hoàn tiền và xoá đơn.** Khi huỷ, `settlePaymentsForCancel` chạy trong transaction của đơn: đóng mọi trang còn mở, tập hợp các khoản cần hoàn, rồi hoàn tiền và ghi nhận ngay ngoài transaction (`refundAttempt`, khóa `refund-<orderPaymentId>`) để một lỗi sau đó cuộn transaction không làm mất dấu khoản đã hoàn. Hoàn tiền thất bại ném lỗi và huỷ bị từ chối; thành công thì đơn có `paymentStatus: refunded`, phát `orderRefunded` và gửi tin cho khách. Xoá đơn đang mở mà đã trả online bị từ chối; đơn chưa trả có trang mở thì trang bị đóng trước khi xoá.
9. **Giám sát vận hành liên quan.** `orderService.afterStatusChange`, `afterPaid` và `announcePlaced` đều bọc phần thông báo trong `try/catch` riêng để lỗi gửi/nhắc không làm hỏng đơn. Push đơn mới đi hàng `notification` (jobId `new-order-<orderId>`), chỉ tới thành viên bật `notificationTypes.newOrder`; email chưa được gửi. Chi tiết vòng đời, refund và các trường hợp biên nằm ở [ecommerce.md — Order lifecycle](../../ecommerce.md#order-lifecycle) và [ecommerce.md — Online payments](../../ecommerce.md#online-payments-stripe-paypal).

### 4. WhatsApp cart và giỏ bỏ quên

```mermaid
flowchart TD
  A["Khách gửi giỏ từ catalog WhatsApp"] --> B["Webhook kênh: message type order"]
  B --> C["enrichInboundCommerce: resolve sản phẩm, lưu inboundOrder"]
  C --> D["emit shoppingCartSent"]
  D --> E{"canAutomate?"}
  E -->|"không"| Z["Dừng"]
  E -->|"có"| F["integration: replyToInboundCart, jobId inbound-cart-reply-messageId"]
  F --> G["buildInboundCartReply: thay Cart bằng item khớp, bỏ và đếm item lạ"]
  G --> H{"Store đang nhận đơn và có item?"}
  H -->|"không"| Z
  H -->|"có"| I["chat sendFlowMessage: tin tổng kết và nút CHECK OUT"]
  I --> J["Khách mở /shop/workspaceId/cart và checkout"]
  K["scanAbandonedCarts mỗi phút"] --> L["claimAbandoned: Cart đến hạn và chưa được nhắc"]
  L --> M["remindAbandonedCart: cartAbandoned và flow abandonedCartFlowId"]
```

1. **Tin nhắn giỏ đi vào.** Integration điền `commerce` (`cartSent`: catalog id, note, items với retailer id, quantity, price, currency) và không tự resolve sản phẩm. Worker gọi `enrichInboundCommerce`: `productMessageService.resolveInboundProducts` tra cứu tối đa hai truy vấn có index (connection catalog, rồi các item) để map retailer id sang sản phẩm của workspace; kết quả lưu vào `contentAttributes.inboundOrder`. Tra cứu là best effort: item lạ vẫn giữ danh tính với `product: null`, message vẫn được lưu và công bố; item không khớp bị bỏ khi đưa vào `Cart` và được đếm. Sự kiện `shoppingCartSent` phát một lần cho message mới hoặc vừa được promote, từ contact (không phải echo); standby copy công bố snapshot đã lưu. Channel không có catalog source thì không lưu reference và không phát. Chi tiết ở [product-messages.md](../../product-messages.md).
2. **Trả lời giỏ.** Với `canAutomate` và giỏ vừa lưu, `received-message` xếp `replyToInboundCart` (hàng `integration`, jobId `inbound-cart-reply-<messageId>`), nên webhook gửi lại không trả lời hai lần. Handler bọc `withBlockedOwnerGuard`, gọi `webshopService.buildInboundCartReply`: trả `null` khi store tắt nhận đơn hoặc không còn item nào bán ở đây; ngược lại `replaceFromInboundCart` thay `Cart` của contact bằng các item khớp, rồi dựng tin tổng kết (số lượng, tạm tính, giao hàng, phí khác, tổng, số item bị bỏ) bằng ngôn ngữ workspace, kèm nút **CHECK OUT** mở trang giỏ (`buildWebshopButtonUrl`) hoặc `checkoutLink` khi `checkoutMode: externalLink`. Tin đi qua `chat` `sendFlowMessage` với một step `sendText` tổng hợp (`flowId: ""`) và jobId `inbound-cart-checkout-<messageId>`, nên link được bọc như nút của flow và `{{shop_token}}` được ký cho contact lúc gửi. Giỏ WhatsApp không tự tạo đơn; khách checkout trên web shop.
3. **Giỏ bỏ quên.** Bật bằng `general.abandonedCartDelayMinutes` (null là tắt; các lựa chọn cố định trong `ABANDONED_CART_DELAY_MINUTES`) và `general.abandonedCartFlowId`. Cron `scanAbandonedCarts` chạy mỗi phút (giây thứ 16, distributed lock 55 giây, tối đa 20 lô × 100 giỏ), gọi `cartRepository.claimAbandoned`: chọn giỏ có item, chưa có `abandonedNotifiedAt`, `lastActivityAt` cũ hơn `now - delay` theo đúng predicate của partial index `Cart_abandoned_due_idx`, khóa `FOR UPDATE SKIP LOCKED` rồi đặt `abandonedNotifiedAt = now`. Nhờ vậy một lần bỏ giỏ chỉ được nhắc một lần; khách thay đổi giỏ sẽ xóa `abandonedNotifiedAt` và lần bỏ sau lại được nhắc.
4. **Nhắc giỏ.** Với mỗi giỏ đã claim, dưới `withBlockedOwnerGuard`, `webshopService.remindAbandonedCart` kiểm tra lại cờ delay, so `lastActivityAt` (khách vừa đổi giỏ thì bỏ qua — `stale`), báo giá lại và bỏ qua nếu không còn dòng đặt được (`empty`). Sau đó nó phát `cartAbandoned` (kèm kênh, hội thoại, số item, tổng tiền, danh sách sản phẩm) và nếu có `abandonedCartFlowId` thì xếp `integration.sendFlow` với jobId `abandoned-cart-flow-<cartId>-<lastActivityAtMs>` — một lần cho mỗi lần bỏ giỏ. Contact không có hội thoại chỉ nhận sự kiện; lỗi nhắc được log, không retry (giỏ đã được claim). `cartAbandoned` tới trigger engine và webhook ra như các sự kiện thương mại khác.

### 5. Đồng bộ cửa hàng Shopify và WooCommerce

```mermaid
flowchart TD
  U["Merchant: Settings / Shopify hoặc WooCommerce"] --> C["connect: kiểm tra credentials, đăng ký webhook, lưu integration mã hóa, xếp full sync"]
  C --> Q["integration: shopifySync hoặc woocommerceSync"]
  Q --> S["syncService.run: sản phẩm, biến thể, tồn kho, mã giảm giá/coupon, đơn 60 ngày, announce=false"]
  W["Webhook /api/shopify/workspaceId/webhook hoặc /api/woocommerce/workspaceId/webhook"] --> V{"Chữ ký hợp lệ?"}
  V -->|"không"| X["400 hoặc 401"]
  V -->|"có"| QW["integration: shopifyWebhook hoặc woocommerceWebhook, một job mỗi delivery"]
  QW --> RE["Đọc lại object từ store: syncProduct, syncOrder, syncDiscount, syncCoupon"]
  S --> SO["orderService.syncExternal"]
  RE --> SO
  M["Web shop checkout"] -->|"webCheckout"| WC["paymentUrl: Shopify cart permalink hoặc trang thanh toán đơn Woo"]
  M -->|"inApp"| IA["orderCreate Shopify hoặc đơn COD processing Woo, mirror ngay, trừ Cart"]
  WC --> W
```

1. **Store source và dòng mirror.** `EcommerceSettings.storeSource` nhận `chatbotx` (catalog của InboxOS, mặc định), `shopify` hoặc `woocommerce`; mỗi dòng `Product`, `ProductCategory`, `Vendor`, `DiscountCode` mang `source` (+ `externalId` khi store có id), và mọi danh sách chỉ hiện dòng của source hiện tại (`resolveStoreSource`, cache theo tag settings). Chuyển sang cửa hàng ngoài sẽ xếp full sync (`syncSwitchedStore`); chuyển qua lại chỉ ẩn dòng, không xoá. Dòng mirror là read-only: tạo/sửa sản phẩm, category, vendor, mã giảm giá khi đang ở mode ngoài, hoặc chuyển/xoá đơn mirror, đều nhận `externalStoreManaged` (409, `data.store`). Trạng thái `Product.status` theo store; `ProductCategory.isVisible` và `Vendor.isActive` vẫn của InboxOS vì chúng quyết định web shop hiển thị gì. Ngắt kết nối sẽ đưa store về `chatbotx` (nếu đang bán từ store đó). Chi tiết ở [shopify.md — Store source](../../shopify.md#store-source).
2. **Kết nối Shopify.** `shopifyIntegrationService.connect` nhận `authKind: "token"` (access token `shpat_…` + app secret) hoặc `"clientCredentials"` (Client ID/Secret; access token 24 giờ xin bằng client credentials grant, làm mới dưới Redis lock). Credential lưu mã hóa trên `IntegrationShopify.encryptedAuth` (AAD `shopify:<workspaceId>`), app secret cũng dùng để xác minh webhook. Scope cần: `read_products`, `read_inventory`, `read_orders`, `write_orders`, `read_customers`, `read_discounts`, `read_fulfillments` (`write_orders` chỉ cho In-App; `read_orders` chỉ tới 60 ngày). Connect kiểm tra credential bằng truy vấn `shop`, đăng ký `/api/shopify/<workspaceId>/webhook` cho mọi topic trong `SHOPIFY_WEBHOOK_TOPICS` (sản phẩm, tồn kho, đơn, fulfillment, discount, `app/uninstalled`), thay connection cũ cùng subscription của nó, lưu row và xếp full sync. Ngắt kết nối và purge gỡ subscription best effort.
3. **Kết nối WooCommerce.** `wooCommerceIntegrationService.connect` nhận `siteUrl` (`https`), `consumerKey`/`consumerSecret` (quyền Read/Write). Địa chỉ được chuẩn hóa và kiểm tra không trỏ tới IP riêng/nội bộ (`checkSsrfSafety`), rồi kiểm tra lại trước mỗi lần dùng credential. Key được thử bằng HTTP Basic; host bỏ header `Authorization` thì thử lại trong query string và lưu `authMode`. Connect đọc tiền tệ store, tạo webhook secret, đăng ký `/api/woocommerce/<workspaceId>/webhook` cho `WOOCOMMERCE_WEBHOOK_TOPICS` (`product.*`, `order.*`, `coupon.*`), lưu `IntegrationWoocommerce` (mã hóa AAD `woocommerce:<workspaceId>`), gỡ webhook cũ rồi xếp full sync. Permalink của WordPress không được để Plain. Địa chỉ được kiểm tra công khai lại trước mọi lần dùng key.
4. **Hai job sync.** `shopifySync` và `woocommerceSync` chạy trên hàng đợi `integration` dưới `withBlockedOwnerGuard`. Mỗi workspace chỉ có một sync: `syncStatus` được claim (`queued`) trước khi xếp job, một sync `running` quá 30 phút được coi là đã chết; jobId `shopify-sync-<ws>-<scope>-<ts>` / `woocommerce-sync-<ws>-<scope>-<ts>`. `run` ghi `running`, đọc lại tiền tệ store và áp vào `payments.currency`, rồi sync catalog (sản phẩm, biến thể, tồn kho), mã giảm giá/coupon, và đơn tạo trong 60 ngày. Thành công ghi `succeeded`, `lastSyncedAt`, số sản phẩm/đơn; lỗi ghi `failed` + `syncError`; Shopify 401 đánh dấu connection `invalid` thay vì retry, 403 (thiếu scope hoặc protected customer data) làm sync lỗi nhưng connection vẫn `active`. Với WooCommerce, yêu cầu sync cũng bật lại các webhook của chúng ta mà Woo đã tự tắt sau lỗi giao.
5. **Webhook và job đọc lại object.** Route `/api/shopify/<workspaceId>/webhook` kiểm tra HMAC (Web Crypto), sau đó là shop domain, rồi xếp `shopifyWebhook`; route `/api/woocommerce/<workspaceId>/webhook` trả 200 cho ping tạo webhook, kiểm tra `X-WC-Webhook-Signature` và `X-WC-Webhook-Source`, rồi xếp `woocommerceWebhook`. Mỗi delivery sinh một job: Shopify dùng `X-Shopify-Webhook-Id` (jobId `shopify-webhook-<id>`), Woo băm `X-WC-Webhook-ID`, `X-WC-Webhook-Delivery-ID` và body (jobId `woocommerce-webhook-<hash>`) vì delivery id của Woo chỉ là hash của webhook và giây hiện tại — hai thay đổi trong cùng giây vẫn thành hai job, còn một body lặp lại chỉ một job. Job chỉ nhận id rồi **đọc lại object từ store** theo GID/id, nên delivery đến muộn hay sai thứ tự vẫn ghi trạng thái hiện tại; `app/uninstalled` đánh dấu connection Shopify `invalid`; `order.deleted` của Woo giữ nguyên bản mirror; sau mỗi order webhook của Woo, các sản phẩm trong đơn được đọc lại vì Woo không gửi product webhook khi đơn lấy/trả tồn kho.
6. **Mapping.** Sản phẩm Shopify: type → category, vendor → vendor (khớp theo tên trong source `shopify`), option/variant map một-một, variant giữ `externalId` qua các lần sync để giỏ không hỏng; sản phẩm không có option không giữ variant, `Product.externalVariantId` là variant duy nhất. Woo: `publish` visible → `active`; `publish` hidden hoặc `private` → `unlisted`; `draft`/`pending`/`future` → `draft`; `simple` không có variant; `variable` có option/variant, variation private thành variant tắt; variation với thuộc tính "Any …" sinh một variant cho mỗi giá trị (`externalId` dạng `{variationId}~{attribute}={value}`); `grouped`/`external` không mirror; category đầu tiên khác "Uncategorized", brand đầu tiên thành vendor; stock managed → `inventoryQuantity`. Coupon/discount mà giỏ của ta định giá được mới thành `DiscountCode` (percentage, fixed amount/fixed_cart, free shipping, toàn đơn hoặc sản phẩm liệt kê); các loại khác (collection, buy X get Y, theo category/email, exclusions…) bị bỏ qua và vẫn dùng được khi khách nhập trên checkout của store. Đơn Shopify map sang `status`/`paymentStatus`/`fulfillmentStatus` như bảng trong [shopify.md — Orders](../../shopify.md#orders); đơn Woo theo bảng trong [woocommerce.md — Orders](../../woocommerce.md#orders) (Woo không có trạng thái "shipped" nên trigger `orderShipped` không bao giờ phát cho đơn Woo; tracking đọc từ meta của extension Shipment Tracking nếu có).
7. **Đơn mirror và liên kết contact.** `orderService.syncExternal` ghi đơn theo `Order.externalId` (tạo lần đầu với số đơn riêng của InboxOS và `externalName` như `#1004`; cập nhật các lần sau; `nextMirroredStatus` chỉ cho trạng thái tiến lên, đơn `concluded`/`cancelled` giữ nguyên). Không có stock, redemption hay trang thanh toán nào bị đụng tới. Contact được tìm từ thuộc tính `cbx_ref` — shop token 30 ngày mà checkout của ta đóng lên cart permalink/`orderCreate` (Shopify) hoặc order meta (Woo) — nếu không có thì tìm contact có đúng email (lowercase) hoặc phone (E.164 theo quốc gia giao hàng/billing); đơn của người chưa từng liên hệ không có contact và không phát trigger. `announce` quyết định có thông báo hay không: webhook đơn (`orders/create`, `orders/updated` của Shopify; `order.*` của Woo) chỉ khi `storeSource` đang là store đó; In-App checkout luôn thông báo; full sync không bao giờ thông báo (đơn lịch sử được ghi im lặng). Nếu checkout In-App và `orders/create` cùng tạo một đơn, bên thua cuộc đua `Order_workspaceId_externalId_key` ghi lại thành cập nhật. Đơn Web Checkout từ shop link còn trừ các dòng đã mua khỏi giỏ của khách (`removeOrderedFromCart`).
8. **Checkout trên cửa hàng ngoài.** `webshopService.checkout` rẽ sang `checkoutOnExternalStore` khi `storeSource` là `shopify`/`woocommerce`, chọn adapter theo nguồn và nhánh theo `checkout.externalCheckoutMethod`. `webCheckout`: Shopify trả về cart permalink `https://{shop}/cart/{variant}:{qty},…?checkout[email]=…&discount=…&attributes[cbx_ref]=…` làm `paymentUrl`; Woo tạo đơn `pending` (dòng, khách, phí giao, coupon, meta `cbx_ref`, `cbx_checkout=web`) rồi trả `payment_url` hoặc `/checkout/order-pay/{id}/?pay_for_order=true&key=…`. Đơn Woo `webCheckout` chưa được mirror khi còn `pending`/`failed`/`cancelled`; nó chỉ xuất hiện và rời giỏ khi đã trả hoặc chuyển trạng thái khác. `inApp`: Shopify gọi `orderCreate` COD (`DECREMENT_OBEYING_POLICY`), mirror ngay và trừ giỏ; Woo tạo đơn `processing` COD, mirror ngay và trừ giỏ. `checkout.externalAutoApplyDiscounts` tắt thì mã giảm giá bị ẩn khỏi giỏ và không truyền sang store. `checkoutMode` không áp cho cửa hàng ngoài; cửa hàng ngoài cũng không dùng `orderService.place`.
9. **Ngắt kết nối và thay store.** Ngắt Shopify đưa store về `chatbotx`; ngắt Woo cũng vậy nếu đang bán từ Woo. Kết nối một site Woo khác giữ đơn của site cũ tách biệt (vì `externalId` gồm cả site, ví dụ `example.com#1234`), còn sản phẩm/coupon trùng id bị site mới tiếp quản ở lần sync kế. Kết nối lại Shopify thay connection cũ và subscription cũ. Xoá workspace gọi teardown best effort để gỡ webhook/subscription.

## Nhánh, lỗi và idempotency

### Từ chối ở web shop và tạo đơn

| Tình huống | Kết quả |
| --- | --- |
| Store tắt nhận đơn hoặc workspace bị đóng băng | `webshopClosed` với `reason: "orderingUnavailable"` |
| Ngoài giờ mở cửa của store hoặc của một vendor trong giỏ | `webshopClosed` với `reason: "outsideOpenHours"` (kèm `vendorName` nếu do vendor) |
| `checkoutMode: externalLink` gọi checkout tích hợp | `webshopClosed` với `reason: "orderingUnavailable"` |
| Thiếu trường người mua bắt buộc, thiếu địa chỉ hoặc quốc gia không trong `shippingCountries` | Lỗi validation theo trường |
| Giỏ rỗng, hoặc không còn dòng nào đặt được | `orderEmpty` hoặc `orderProductUnavailable`; giỏ giữ nguyên |
| Dưới minimum order hoặc minimum của vendor | `orderBelowMinimum` / `orderBelowVendorMinimum` |
| Sản phẩm hết tồn kho (không cho mua quá tồn) | `orderOutOfStock`; cả đơn bị từ chối |
| `shippingType` store không hỗ trợ, hoặc phương thức thanh toán không được cung cấp | `orderShippingTypeUnavailable` / `paymentMethodUnavailable` |
| Đơn online không có contact | `orderPaymentContactRequired` |
| Mã giảm giá không dùng được | `quote` trả `discountError`; `place` ném lỗi tương ứng |
| Preview đặt đơn hoặc chấm sao | `webshopPreviewOnly`; quá giới hạn tần suất thì `rateLimited` |
| Trang thanh toán không mở được sau khi đã tạo đơn | `undoUnpayableOrder`: huỷ đơn, trả stock/mã, trả dòng về giỏ rồi trả lỗi |
| Double submit hoặc dòng đã bị tab khác đặt hết | Khóa giỏ trong `onPlaced`; lần thứ hai rollback (`orderEmpty`), không tạo đơn thứ hai |

Lỗi phía người dùng được trả về dưới dạng mã lỗi để trang shop dịch (`features/webshop/lib/shop-action.ts`); server trả về mã thay vì câu tiếng Anh. Giỏ của web shop chỉ ghi dòng khi sản phẩm còn bán được; giảm dòng không cần điều kiện này.

### Trạng thái đơn và thanh toán

- **Đua trạng thái.** Bước chuyển dùng một câu `UPDATE ... WHERE status IN (allowed)` trong transaction có khóa dòng; lệnh thua nhận `orderInvalidStatusTransition` (409). Service, public API và nút trên trang đơn đều đọc cùng `ORDER_STATUS_TRANSITIONS`.
- **Huỷ và hoàn tiền.** Huỷ đơn online đã trả chạy `settlePaymentsForCancel`; refund lỗi thì huỷ bị từ chối (`orderRefundFailed`), không có trạng thái nửa vời. Một refund đã thực hiện được ghi nhận ngay ngoài transaction nên retry không hoàn hai lần; khóa idempotency `refund-<orderPaymentId>` cũng chặn điều đó ở provider.
- **Tiền đến muộn hoặc sai.** `syncAttempt` không tin dữ liệu webhook mà hỏi lại provider. Tiền sai số tiền/tiền tệ, đến cho đơn đã huỷ/đã trả/đã xoá được hoàn (trừ đơn đã xoá: chỉ log vì đơn có thể đã được giao trước khi xoá). Huỷ vì hết hạn thấy trang vừa được trả thì dừng huỷ (`LatePaymentArrivedError`) và giữ đơn.
- **Provider không phản hồi.** `expireUnpaidOrders` dời deadline 5 phút; thanh toán `processing` xem lại sau 60 phút; owner bị chặn dời 60 phút. Một đơn không chặn cả lô; cron chạy dưới distributed lock 55 giây nên nhiều worker không quét trùng.
- **Ngắt provider.** Đang có đơn mở cần tài khoản (chờ tiền, hoặc đã trả nhưng đơn còn mở vì huỷ sẽ hoàn qua tài khoản đó) thì không cho ngắt hay đổi tài khoản (`paymentProviderInUse`); key Stripe của platform thuộc tài khoản khác hoặc xoá khi còn store dùng bị từ chối (`stripePlatformAccountInUse`). Sự kiện `account.application.deauthorized` gỡ connection; sự kiện cũ hơn connection bị bỏ qua.
- **Đơn mirror.** Không có stock, mã giảm giá hay trang thanh toán; `nextMirroredStatus` không cho lùi; trạng thái cuối không đổi. `syncExternal` chịu được race tạo trùng qua unique index.
- **Provider test/sandbox.** Key sandbox/test vẫn nhận tiền test; settings và trang đơn có đánh dấu, không có gì khác chặn.

### Idempotency và chống trùng

| Cơ chế | Khóa hoặc ràng buộc | Nơi áp dụng |
| --- | --- | --- |
| Số đơn | `EcommerceOrderCounter` khóa dòng trong transaction; `Order_workspaceId_number_key` là chốt cuối | `orderService.place`, `syncExternal` |
| Tồn kho | Khóa sản phẩm `ORDER BY id FOR UPDATE`, trừ có điều kiện không âm | `takeStock`, `returnStock` |
| Giỏ | Khóa dòng giỏ (`lockOrCreate`/`findForUpdate`); unique `(workspaceId, contactId)` | `changeCart`, `onPlaced`, `removeOrderedFromCart` |
| Mã giảm giá | Khóa dòng mã, kiểm tra lại mọi điều kiện, `usedCount + 1` có điều kiện; `DiscountCodeRedemption_orderId_key`; `DiscountCode_usedCount_check` | `discountCodeService`, `orderService.place` |
| Đơn mirror | `Order_workspaceId_externalId_key`; khi đua tạo, bên thua ghi lại thành cập nhật | `orderService.syncExternal` |
| Trang thanh toán | `order-payment-<orderPaymentId>`; lần capture PayPal có key riêng `capture-<paymentId>-<uuid>`; refund `refund-<paymentId>` | `orderPaymentService`, `settle.ts` |
| Webhook thanh toán | `order-payment-event-<provider>-<eventId>` | `order-payment/webhooks.ts` |
| Trả lời giỏ WhatsApp | `inbound-cart-reply-<messageId>`; message gửi đi có jobId `inbound-cart-checkout-<messageId>` | `received-message`, `reply-to-inbound-cart.ts` |
| Nhắc giỏ bỏ quên | `abandonedNotifiedAt` + `FOR UPDATE SKIP LOCKED`; flow jobId `abandoned-cart-flow-<cartId>-<lastActivityAtMs>` | `claimAbandoned`, `remindAbandonedCart` |
| Push đơn mới | `new-order-<orderId>` | `announcePlaced` |
| Sync Shopify/Woo | `syncStatus` claim trước khi queue; jobId kèm `requestedAt` | `shopify/integration.service.ts`, `woocommerce/integration.service.ts` |
| Webhook Shopify/Woo | `shopify-webhook-<webhookId>`; `woocommerce-webhook-<hash của webhookId, deliveryId và body>` | `shopify/webhooks.ts`, `woocommerce/webhooks.ts` |
| Product messages | `prepareOutgoing` chạy trước khi tạo `Message`; lỗi thì không có row | `send-flow-step`, `create-outgoing` |

### Đồng bộ và cửa hàng ngoài

- **Chữ ký và route.** Shopify trả 401 khi HMAC sai, 404 khi workspace chưa kết nối, 200 khi delivery từ domain store khác hoặc body/đối tượng không nhận ra (bỏ qua); Woo trả 200 cho ping, 401 khi chữ ký sai, 404 khi chưa kết nối, 500 khi lỗi xử lý để provider gửi lại (Woo có thể tự tắt webhook sau nhiều lần lỗi). Payment webhook trả 400 cho chữ ký sai, 404 khi chưa có secret, 200 ngay sau khi xếp job; lỗi xử lý sau đó trả 500 để provider gửi lại.
- **Job đọc lại dữ liệu.** Mọi webhook store chỉ mang id; job đọc object hiện tại từ store, nên hai delivery đến ngược thứ tự không ghi đè trạng thái mới bằng trạng thái cũ. Với Woo, hai thay đổi cùng giây vẫn thành hai job vì jobId băm kèm body; một body lặp lại chỉ một job. Webhook trùng của thanh toán chỉ một job theo event id, và job hỏi lại provider.
- **Sync lỗi.** Sync 401 đánh dấu connection `invalid` (không retry); lỗi khác ghi `syncStatus: failed` + `syncError` rồi ném lại cho BullMQ. Sync đang `running` quá 30 phút bị coi là chết và không chặn sync mới. Thay store hoặc disconnect giữa chừng: connect lỗi trước khi lưu chỉ gỡ webhook/subscription nó vừa tạo, connection đang chạy vẫn nguyên.
- **Trạng thái chỉ tiến.** `nextMirroredStatus` không cho đơn mirror quay lại; đơn `concluded`/`cancelled` giữ nguyên kể cả khi store báo fulfillment bị huỷ. Webhook chỉ thông báo khi `storeSource` đang là store đó; In-App luôn thông báo; full sync ghi im lặng.
- **Checkout ngoài lỗi.** Woo từ chối coupon thì checkout lỗi `woocommerceOrderRejected`; đơn `webCheckout` Woo còn `pending`/`failed`/`cancelled` không xuất hiện ở InboxOS và không trừ giỏ. Web Checkout của Shopify có thể không bao giờ quay lại nếu khách bỏ ngang; không có đơn nào được tạo phía InboxOS cho tới khi `orders/create` về.
- **Read-only guard.** Ngoài product/category/vendor/discount code/order, các service kiểm tra `source` của dòng; ở mode `chatbotx`, dòng của store ngoài không được liệt kê nên không chạm tới. Bật lại `storeSource` sẽ xếp sync để làm mới catalog và đơn gần đây.

### Giỏ bỏ quên, WhatsApp cart và product messages

- **Giỏ bỏ quên:** mỗi giỏ được claim một lần; khách đổi giỏ làm mới `lastActivityAt` và xoá `abandonedNotifiedAt`; scan thấy `lastActivityAt` đã đổi thì bỏ qua (`stale`); giỏ không còn hàng đặt được bị bỏ (`empty`); owner bị chặn: giỏ vẫn bị claim nhưng bỏ qua; lỗi nhắc chỉ log, không retry. Không tự tạo đơn, không tự gửi tin ngoài flow/trigger đã cấu hình.
- **WhatsApp cart:** tra cứu sản phẩm best effort, item lạ không chặn message; store tắt nhận đơn hoặc không có item bán được thì không trả lời; mỗi message giỏ chỉ một lần trả lời; giỏ WhatsApp không phát `productAddedToCart` (chỉ `shoppingCartSent`).
- **Product messages:** flow dùng `onMissing: "drop"` (có thể gửi thiếu, kèm ErrorLog; quá ít thì step lỗi); inbox/API dùng `"reject"` (422 `productsNotSendable`); message hợp lệ nhưng gửi lỗi kênh thì row vẫn tồn tại với lỗi gửi như tin thường; ngoài cửa sổ 24h, composer ẩn và gửi sẽ lỗi. Không tạo message nếu bước không gửi được (không có phantom row).
- **Tìm sản phẩm:** tìm lỗi thì rơi xuống trả lời thường; chỉ trả tối đa 10 sản phẩm; không dùng câu tin nhắn làm từ khóa tìm kiếm.

## Dữ liệu và trạng thái

| Thực thể | Bảng | Dữ liệu và khóa quan trọng |
| --- | --- | --- |
| Catalog | `Product`, `ProductVariant`, `ProductCategory`, `Vendor`, `ProductAddon` | Product: giá, giảm giá, thuế, tồn kho, `status`, `source`, `externalId`, `vendorId`, category/sub-category. Variant thuộc product; category có `isVisible`, `rank`, ảnh; vendor có luật giảm giá/minimum/giờ mở; mọi dòng catalog có `source` |
| Giỏ | `Cart` | Một dòng mỗi `(workspaceId, contactId)`; `items` (jsonb: `productId`, `variantId`, `quantity`), `discountCode`, `contactInboxId`, `lastActivityAt`, `abandonedNotifiedAt`; không bao giờ lưu giá. Partial index `Cart_abandoned_due_idx` phục vụ cron |
| Đơn | `Order` | `status`, `source`, `paymentMethod`, `paymentStatus`, `fulfillmentStatus`, tiền tệ và các tổng tiền (`subtotal`, `discountTotal`, `couponDiscount`, `shippingTotal`, `serviceFeeTotal`, `taxTotal`, `total`), `discountCode` (text snapshot), `paymentExpiresAt`, `paidAt`, `cancelReason`, `rating`/`ratingComment`, `externalId`/`externalName`, liên kết contact/inbox/conversation (`SET NULL` khi xoá); unique `(workspaceId, number)` và `(workspaceId, externalId)` |
| Dòng và lịch sử | `OrderItem`, `OrderStatusHistory` | `OrderItem` sao chép tên, variant, SKU, ảnh, vendor, giá, `stockTaken` khi đặt; `OrderStatusHistory` ghi `fromStatus`, `toStatus`, actor (`user`, `apiToken`, `system`, `contact`), ghi chú |
| Mã giảm giá | `DiscountCode`, `DiscountCodeRedemption` | `code` unique theo workspace + source (không phân biệt hoa thường), loại (`percentage`, `fixedAmount`, `freeShipping`), phạm vi, minimum, `usageLimit`, `usedCount`, `customerFilter`, thời gian hiệu lực; redemption tối đa một dòng mỗi đơn; `usedCount` có check constraint |
| Thanh toán | `EcommercePaymentProvider`, `OrderPayment` | Provider: một dòng mỗi `(workspaceId, provider)`; Stripe Connect giữ `externalAccountId` + `platformCredentialId`, key/PayPal giữ secret mã hóa. `OrderPayment`: `providerReference` unique theo provider, `status` (`open`, `paid`, `expired`, `refunded`), `amount`, `currency`, `checkoutUrl`, `expiresAt`, `transactionId`, `refundId`, `livemode` |
| Cấu hình | `EcommerceSettings`, `EcommerceOrderCounter`, `EcommerceOpenHours` | Settings một dòng mỗi workspace, ghi cả khối; `storeSource`, `orderingAvailable`, tiền tệ, phương thức thanh toán, phí giao, `checkout.*`, `abandonedCart*`; counter giữ số đơn cuối; open hours theo workspace timezone |
| Cửa hàng ngoài | `IntegrationShopify`, `IntegrationWoocommerce` | Một dòng mỗi workspace; `status` (`active`/`invalid`), `syncStatus`, `syncError`, `lastSyncedAt`, số sản phẩm/đơn, danh sách webhook/subscription id, `encryptedAuth` |
| Meta Catalog | `MetaCatalogItem`, `IntegrationMetaCatalog`, `MetaCatalogSyncRun` | Item nối sản phẩm với catalog/retailer id; connection giữ catalog đang chọn; sync run giữ trạng thái push/import và lease để cron phục hồi |

**Trạng thái chính:**

- `Order.status`: `pending` → `accepted` → `shipped` → `concluded`; mọi trạng thái chưa kết thúc có thể → `cancelled` (theo `ORDER_STATUS_TRANSITIONS`).
- `Order.paymentStatus`: `unpaid`, `paid`, `refunded`; `Order.fulfillmentStatus`: `unfulfilled`, `partial`, `fulfilled` (chủ yếu cho đơn mirror).
- `OrderPayment.status`: `open` → `paid` | `expired`; `paid` → `refunded` (và tiền thừa có thể bị hoàn từ `open`).
- `Order.source`: `webshop`, `api`, `manual`, `shopify`, `woocommerce`; `storeSource`: `chatbotx`, `shopify`, `woocommerce`.
- `checkoutMode`: `default`, `externalLink`, `flow`, `productPage`; `orderConfirmationMode`: `default`, `flow`, `none`; `externalCheckoutMethod`: `webCheckout`, `inApp`.

**Tiền tệ và giá:** số tiền là đơn vị chính (`12.5` USD) trong `numeric(19,4)`; một dòng là `gross = unitPrice × quantity`, trừ `Product.discount` %, rồi `Product.taxes` % trên phần còn lại; đơn cộng phí giao (chỉ đơn giao hàng) và phí dịch vụ (`serviceFeePercent` trên subtotal − giảm giá). Minimum của store đọc sau mọi giảm giá, kể cả mã; minimum của vendor đọc trên các dòng của vendor. Đơn đặt từ product id tính theo `EcommerceSettings.payments.currency` và dùng giá sản phẩm đang lưu; store bán từ Shopify/WooCommerce tự lấy tiền tệ của store đó (`adoptExternalStoreCurrency`). Giỏ không lưu giá; snapshot `inboundOrder` của WhatsApp giữ giá/tiền tệ Meta gửi, còn khi vào `Cart`, báo giá và đặt đơn đều tính lại theo catalog và cửa hàng.

### Sự kiện thương mại

| Sự kiện | Phát bởi | Ghi chú |
| --- | --- | --- |
| `newOrder` | `orderService.announcePlaced` | Sự kiện thông báo đơn mới (`ORDER_STATUS_EVENTS.pending`); đơn online chỉ phát sau khi đã trả tiền; đơn mirror tạo ở trạng thái sau `pending` phát `newOrder` trước rồi mới tới sự kiện của trạng thái đó |
| `orderAccepted`, `orderShipped`, `orderConcluded`, `orderCancelled` | `orderService.afterStatusChange` | Một sự kiện cho mỗi lần đổi trạng thái (theo `ORDER_STATUS_EVENTS`); đơn mirror phát khi `announce` bật |
| `orderPaid` | `orderService.afterPaid`; `syncExternal` khi đơn mirror chuyển sang đã trả | Trước `newOrder` của đơn online |
| `orderRefunded` | `afterStatusChange` khi huỷ có hoàn tiền | Chỉ khi tiền thực sự được hoàn |
| `productOrdered` | Cùng lượt thông báo đơn mới | Một lần cho mỗi đơn; điều kiện sản phẩm tùy chọn (khớp bất kỳ sản phẩm nào trong đơn) |
| `productAddedToCart`, `productRemovedFromCart` | `webshopService.changeCart` → `emitCartItemChanged` | Chỉ giỏ web shop; điều kiện sản phẩm tùy chọn |
| `categoryAddedToCart` | Cùng lần thêm nếu sản phẩm có category | Điều kiện category; sub-category cũng khớp |
| `cartAbandoned` | `webshopService.remindAbandonedCart` | Kèm danh sách sản phẩm, số item, tổng tiền |
| `shoppingCartSent`, `userAskedAboutProduct` | `inbound-commerce.ts` từ tin nhắn kênh | Sự kiện catalog đi vào, không phải sự kiện cửa hàng; xem [product-messages.md](../../product-messages.md) |

Các sự kiện đơn và giỏ phía trên (trừ hai sự kiện catalog đi vào) chỉ phát khi đơn hoặc giỏ gắn với một contact. Chúng thuộc `COMMERCE_EVENT_TYPES` trong `packages/events/src/event-type-registry.ts`: khác sự kiện kênh, chúng tới webhook ra bất kể ai khởi tạo (web shop, thành viên trong app, API). Trigger và webhook nhận cùng sự kiện; payload webhook dùng tên snake_case (`new_order`, `order_accepted`, `order_shipped`, `order_concluded`, `order_cancelled`, `order_paid`, `order_refunded`, `product_ordered`, `product_added_to_cart`, `product_removed_from_cart`, `category_added_to_cart`, `cart_abandoned`) và không chứa `contactInboxId`. Bộ lọc sản phẩm/category do evaluator xử lý (`EVALUATOR_FILTERED_EVENT_TYPES`). Cơ chế trigger, retry, webhook ra và loop protection thuộc [trigger và webhook](triggers-and-webhooks.md); payload chi tiết ở [trigger-actions.md](../../trigger-actions.md).

### Đường vào webhook và trang công khai

| Route | Việc |
| --- | --- |
| `/shop/[workspaceId]` và các trang con `products/[productId]`, `cart`, `categories`, `orders/[orderId]` | Web shop công khai; nằm trong `PUBLIC_ROUTES`; mọi trang cần shop token hợp lệ |
| `/api/shopify/[workspaceId]/webhook` | Shopify gửi thay đổi sản phẩm, tồn kho, đơn, fulfillment, discount; xác minh HMAC với app secret |
| `/api/woocommerce/[workspaceId]/webhook` | WooCommerce gửi thay đổi sản phẩm, đơn, coupon; xác minh chữ ký bằng webhook secret đã đăng ký |
| `/api/payments/stripe/webhook/[platformCredentialId]` | Webhook Stripe Connect của platform; tìm store theo connected account; xử lý cả `account.application.deauthorized` |
| `/api/payments/stripe/workspace/[workspaceId]/webhook` | Webhook trên tài khoản Stripe của chính store (kết nối bằng secret key); chỉ nhận event có metadata của workspace |
| `/api/payments/paypal/[workspaceId]/webhook` | Webhook PayPal của workspace; PayPal xác minh chữ ký theo webhook đã tạo khi kết nối |

## Ghi chú vận hành

- **Cấu hình cửa hàng.** `ecommerceSettings.update` nhận cập nhật từng phần theo nhóm `general`, `payments`, `shipping`, `checkout`. Các ràng buộc chính: `checkoutMode: externalLink` cần `checkoutLink`; `checkoutMode: flow` cần `checkoutFlowId` của workspace; `orderConfirmationMode: flow` cần `orderConfirmationFlowId`; `shippingType` là `none`/`delivery`/`pickup`/`deliveryAndPickup` và pickup cần `storeAddress`; `defaultShippingCountry` phải nằm trong `shippingCountries` khi danh sách được đặt; đơn có `shippingType` store không hỗ trợ bị từ chối. Chọn phương thức thanh toán chưa kết nối bị từ chối (`paymentProviderNotConnected`); PayPal ở tiền tệ không hỗ trợ bị từ chối (`paymentCurrencyUnsupported`). Các tính năng "Pro" (giờ mở cửa, tìm sản phẩm, Facebook Pixel, nhắc giỏ bỏ quên) đi qua `ecommerceSettingsService.resolveProFeatures`, hiện trả `true` cho mọi gói — đây là chỗ duy nhất đặt kiểm tra gói.
- **Kết nối thanh toán và secret.** Kết nối Stripe Connect/PayPal chỉ trong UI bởi super admin; Stripe key còn vào được bằng workspace token scope `ecommerce` (`POST /v1/payment-providers/stripe/api-key`). Mọi lần kết nối/ngắt đều ghi audit. Khi xoá workspace, `paymentProviderService.teardownForPurge` gỡ liên kết bên provider best effort (Stripe deauthorize hoặc xoá webhook; PayPal xoá webhook) trước khi cascade xoá dòng. Việc gửi tiền (Stripe/PayPal) nằm ở `packages/payments`; `packages/business/src/payment-provider` chỉ giữ luật kết nối và tải gateway.
- **Hàng đợi và cron.** `expireUnpaidOrders` chạy mỗi phút tại giây thứ 2; `scanAbandonedCarts` mỗi phút tại giây thứ 16; `reconcileMetaCatalogSyncs` mỗi phút tại giây thứ 48 — đăng ký trong `register-schedules.ts` để không dồn về giây :00. `confirmOrderPayment`, `replyToInboundCart`, `shopify*`/`woocommerce*` sync và webhook chạy trên `integration`; tin tổng kết giỏ, flow xác nhận/checkout chạy qua `chat`; push đơn mới qua `notification`; Meta Catalog push/import qua `default`; sự kiện thương mại đi `trigger`/`webhook`.
- **Theo dõi đồng bộ.** Kiểm tra `shopify.getStatus` / `woocommerce.getStatus`: `status`, `syncStatus`, `syncError`, `lastSyncedAt`, số sản phẩm/đơn. `syncStatus` kẹt `running` quá 30 phút không chặn sync mới; `invalid` nghĩa là key/token bị thu hồi hoặc app bị gỡ — kết nối lại. Shopify 403 (`ACCESS_DENIED`) làm sync lỗi nhưng connection vẫn `active`: bổ sung scope, cài lại app rồi Sync Now. Woo tắt webhook sau lỗi giao: Sync Now bật lại và bắt kịp. Webhook trả 401 nghĩa là secret đã lưu không thuộc app đã đăng ký webhook — kết nối lại bằng đúng secret.
- **Trang shop và ngôn ngữ.** Trang shop, tin xác nhận đơn, tin trạng thái, tổng kết giỏ, nút CHECK OUT và trả lời tìm sản phẩm đều dùng ngôn ngữ workspace (`order/customer-message-strings.ts`); ngôn ngữ khác không có bản dịch sẽ đọc tiếng Anh. Chỉ trang link không hợp lệ (chưa xác minh được workspace) mới theo ngôn ngữ người xem.
- **Public API và agent-first.** Các thao tác quản trị chính có bề mặt public API scope `ecommerce`: đơn (`orders.list`/`get`/`create`/`accept`/`ship`/`conclude`/`cancel`/`getPaymentLink`/`export`/`delete`), sản phẩm, category, vendor, mã giảm giá (`validate` không tiêu lượt), cài đặt, giờ mở cửa, nhà cung cấp thanh toán, Shopify/WooCommerce, carts (`carts.get` trả giỏ đã định giá), liên kết shop (`webshop.getLink`), analytics (`ecommerceAnalytics.get`). Action web shop (giỏ, checkout, chấm điểm) là hành động khách cuối ký bằng shop token nên nằm ngoài quy tắc public API; agent đọc kết quả qua `carts.get` và `orders.*`.
- **Analytics bán hàng.** `ecommerceAnalytics.get` (và tab Analytics) đọc `ecommerceAnalyticsService.getDashboard` trên `orderAnalyticsRepository`: đơn đã huỷ và đơn khác tiền tệ với store không được tính; ngày theo timezone workspace (một ngày thì vẽ theo giờ, dài hơn theo ngày); mỗi số có thay đổi so với khoảng trước; top sản phẩm/vendor là 10 dòng cao nhất theo tổng dòng.
- **Giới hạn đã biết.** Chưa có: phí giao theo vị trí, email cho thành viên khi có đơn mới, add-on sản phẩm trong web shop. Thanh toán: một lần capture PayPal còn `PENDING` giữ đơn chờ và chặn huỷ tới khi PayPal chốt; refund Stripe thất bại muộn (`refund.failed`) không được theo dõi; key sandbox/test vẫn nhận tiền test. WooCommerce: không có trạng thái `shipped` nên trigger `orderShipped` không phát; `product.deleted` cho variation đọc lại product cha thay vì xoá; kết nối site mới giữ đơn site cũ tách biệt. Đơn mirror không bị xoá khi đơn ở store bị xoá: Woo bỏ qua `order.deleted` và Shopify không đăng ký topic xoá đơn trong `SHOPIFY_WEBHOOK_TOPICS`. Tra cứu inbound cho giỏ WhatsApp không được đối soát lại nếu lúc nhận bị lỗi; xem thêm [product-messages.md — Known limitations](../../product-messages.md#known-limitations).
- **Phân biệt với thanh toán WhatsApp.** Yêu cầu thanh toán qua WhatsApp (Pix, Boleto, link thanh toán, nút một chạm) là tính năng riêng, không phải thanh toán đơn hàng của web shop; xem [whatsapp-payment-requests.md](../../whatsapp-payment-requests.md).

## Nguồn và tài liệu liên quan

Tài liệu chuyên sâu:

- [Ecommerce: orders, vendors and store settings](../../ecommerce.md): data model, money/currency, order lifecycle, placing an order, online payments, discount codes, WhatsApp carts, vendors, open hours, web shop, trigger/webhook events, abandoned carts, collections, product search, sales analytics, store settings, public API.
- [Shopify store source](../../shopify.md): store source, connecting (token và client credentials), sync, mapping, currency, orders, checkout, public API, troubleshooting.
- [WooCommerce store source](../../woocommerce.md): connecting, currency, sync, mapping, orders, checkout, limits, troubleshooting.
- [Product messages (`sendProducts` flow step)](../../product-messages.md): sendable products, WhatsApp display rules, inbound carts/product questions, known limitations.
- [Trigger actions and loop protection](../../trigger-actions.md), [Inbound webhooks](../../inbound-webhooks.md): nơi sự kiện thương mại và webhook ra được xử lý.
- [Flows](../../flows.md): cấu trúc flow và step mà checkout/confirmation/abandoned-cart flow gọi tới.
- [Push notifications](../../push-notifications.md): đường gửi của `notifyNewOrder`.
- [WhatsApp payment requests](../../whatsapp-payment-requests.md): tính năng thanh toán qua WhatsApp, tách biệt với đơn web shop.

Workflow liên quan trong cùng thư mục:

- [Kiến trúc hệ thống](../architecture.md) và [Bản đồ workflow](README.md).
- [Trigger và webhook](triggers-and-webhooks.md): event bus → trigger matcher → action; webhook ra; inbound webhook.
- [Thực thi flow](flow-runtime.md): cách flow xác nhận/checkout/giỏ bỏ quên chạy node/step.
- [Gửi ra và chiến dịch](outbound-campaigns.md): gửi tin cho khách và push notification.
- [Tiếp nhận tin nhắn](inbound-messages.md) và [AI trả lời](ai-replies.md): nhánh `shoppingCartSent`/`userAskedAboutProduct` và tìm sản phẩm theo tin nhắn nằm trong automated response.

Mã nguồn chính:

- Đơn và thanh toán: [order/service.ts](../../../packages/business/src/order/service.ts), [order/errors.ts](../../../packages/business/src/order/errors.ts), [order/customer-messages.ts](../../../packages/business/src/order/customer-messages.ts), [order-payment/service.ts](../../../packages/business/src/order-payment/service.ts), [order-payment/settle.ts](../../../packages/business/src/order-payment/settle.ts), [order-payment/webhooks.ts](../../../packages/business/src/order-payment/webhooks.ts), [payment-provider/service.ts](../../../packages/business/src/payment-provider/service.ts), [Stripe Connect webhook route](<../../../apps/builder/src/app/api/payments/stripe/webhook/[platformCredentialId]/route.ts>), [Stripe account webhook route](<../../../apps/builder/src/app/api/payments/stripe/workspace/[workspaceId]/webhook/route.ts>), [PayPal webhook route](<../../../apps/builder/src/app/api/payments/paypal/[workspaceId]/webhook/route.ts>).
- Web shop và giỏ: [webshop/service.ts](../../../packages/business/src/webshop/service.ts), [webshop/product-search.ts](../../../packages/business/src/webshop/product-search.ts), [webshop/collection.ts](../../../packages/business/src/webshop/collection.ts), [shop-token.ts](../../../packages/encryption/src/shop-token.ts), [shop session](<../../../apps/builder/src/features/webshop/lib/shop-session.ts>), [shop-action.ts](../../../apps/builder/src/features/webshop/lib/shop-action.ts), [webshop.action.ts](../../../apps/builder/src/features/webshop/actions/webshop.action.ts), [preview-cart.ts](../../../apps/builder/src/features/webshop/lib/preview-cart.ts), [trang sản phẩm](<../../../apps/builder/src/app/shop/[workspaceId]/products/[productId]/page.tsx>), [trang giỏ](<../../../apps/builder/src/app/shop/[workspaceId]/cart/page.tsx>), [trang đơn](<../../../apps/builder/src/app/shop/[workspaceId]/orders/[orderId]/page.tsx>).
- Catalog, product messages và Meta Catalog: [product/service.ts](../../../packages/business/src/product/service.ts), [product-message/service.ts](../../../packages/business/src/product-message/service.ts), [product-message/catalog-sources.ts](../../../packages/business/src/product-message/catalog-sources.ts), [meta-catalog/operation.service.ts](../../../packages/business/src/meta-catalog/operation.service.ts), [reconcile-meta-catalog-syncs.ts](../../../apps/worker/src/schedule/handlers/reconcile-meta-catalog-syncs.ts), [send-products.ts](../../../packages/flow-config/src/steps/send-products.ts), [send-collection.ts](../../../packages/flow-config/src/steps/send-collection.ts), [send-view-catalog.ts](../../../packages/flow-config/src/steps/send-view-catalog.ts), [send-flow-step.ts](../../../apps/worker/src/chat/handlers/send-flow-step.ts), [product-search.ts](../../../apps/worker/src/integration/handlers/automated-response/product-search.ts).
- Giảm giá, cài đặt, giờ mở cửa và analytics: [discount-code/pricing.ts](../../../packages/business/src/discount-code/pricing.ts), [discount-code/service.ts](../../../packages/business/src/discount-code/service.ts), [ecommerce-settings/service.ts](../../../packages/business/src/ecommerce-settings/service.ts), [ecommerce-settings/store-source.ts](../../../packages/business/src/ecommerce-settings/store-source.ts), [ecommerce-analytics/service.ts](../../../packages/business/src/ecommerce-analytics/service.ts).
- Đồng bộ cửa hàng ngoài: [shopify/integration.service.ts](../../../packages/business/src/shopify/integration.service.ts), [shopify/sync.service.ts](../../../packages/business/src/shopify/sync.service.ts), [shopify/webhooks.ts](../../../packages/business/src/shopify/webhooks.ts), [shopify/checkout.ts](../../../packages/business/src/shopify/checkout.ts), [shopify/mappers.ts](../../../packages/business/src/shopify/mappers.ts), [woocommerce/integration.service.ts](../../../packages/business/src/woocommerce/integration.service.ts), [woocommerce/sync.service.ts](../../../packages/business/src/woocommerce/sync.service.ts), [woocommerce/webhooks.ts](../../../packages/business/src/woocommerce/webhooks.ts), [woocommerce/checkout.ts](../../../packages/business/src/woocommerce/checkout.ts), [woocommerce/mappers.ts](../../../packages/business/src/woocommerce/mappers.ts), [external-store/errors.ts](../../../packages/business/src/external-store/errors.ts), [external-store/orders.ts](../../../packages/business/src/external-store/orders.ts), [Shopify webhook route](<../../../apps/builder/src/app/api/shopify/[workspaceId]/webhook/route.ts>), [WooCommerce webhook route](<../../../apps/builder/src/app/api/woocommerce/[workspaceId]/webhook/route.ts>).
- Worker và cron: [reply-to-inbound-cart.ts](../../../apps/worker/src/integration/handlers/reply-to-inbound-cart.ts), [confirm-order-payment.ts](../../../apps/worker/src/integration/handlers/confirm-order-payment.ts), [inbound-commerce.ts](../../../apps/worker/src/integration/handlers/inbound-commerce.ts), [shopify/index.ts](../../../apps/worker/src/integration/handlers/shopify/index.ts), [woocommerce/index.ts](../../../apps/worker/src/integration/handlers/woocommerce/index.ts), [scan-abandoned-carts.ts](../../../apps/worker/src/schedule/handlers/scan-abandoned-carts.ts), [expire-unpaid-orders.ts](../../../apps/worker/src/schedule/handlers/expire-unpaid-orders.ts), [register-schedules.ts](../../../apps/worker/src/schedule/handlers/register-schedules.ts), [notify-new-order.ts](../../../apps/worker/src/notification/handlers/notify-new-order.ts), [webhook-payload.builder.ts](../../../apps/worker/src/webhook/services/webhook-payload.builder.ts), [worker-config integration queue](../../../packages/worker-config/src/queues/integration/index.ts), [worker-config schedule queue](../../../packages/worker-config/src/queues/schedule/index.ts).
- Event, schema và public API: [event-dispatcher.ts](../../../packages/events/src/event-dispatcher.ts), [event-type-registry.ts](../../../packages/events/src/event-type-registry.ts), [partials/ecommerce.ts](../../../packages/database/src/partials/ecommerce.ts), [schema/order.ts](../../../packages/database/src/schema/order.ts), [schema/cart.ts](../../../packages/database/src/schema/cart.ts), [schema/ecommerce-payment.ts](../../../packages/database/src/schema/ecommerce-payment.ts), [schema/ecommerce-settings.ts](../../../packages/database/src/schema/ecommerce-settings.ts), [schema/discount-code.ts](../../../packages/database/src/schema/discount-code.ts), [cart/repository.ts](../../../packages/database/src/repositories/cart/repository.ts), [orders public API](../../../apps/builder/src/features/orders/api/public.ts), [products public API](../../../apps/builder/src/features/products/api/public.ts), [webshop public API](../../../apps/builder/src/features/webshop/api/public.ts), [shopify public API](../../../apps/builder/src/features/shopify/api/public.ts), [woocommerce public API](../../../apps/builder/src/features/woocommerce/api/public.ts), [public-routes.ts](../../../apps/builder/src/lib/public-routes.ts).
