import type { OrderStatus } from "@inboxos.io/database/partials"

/** The workspace languages the bot's store messages are written in. */
export const CUSTOMER_MESSAGE_LANGUAGES = ["en", "vi"] as const
export type CustomerMessageLanguage =
  (typeof CUSTOMER_MESSAGE_LANGUAGES)[number]

/** Every text the bot sends a customer about the store, in one language. */
export type CustomerMessageStrings = {
  thanks: (name: string) => string
  name: string
  email: string
  phone: string
  address: string
  pickup: string
  date: string
  payment: string
  cod: string
  /** Paid online with a card, through Stripe. */
  card: string
  paid: string
  /** Sent when a cancelled order's online payment went back to the customer. */
  refunded: string
  /** Sent when an online order is cancelled because its payment never came. */
  paymentExpired: string
  total: string
  subtotal: string
  discount: string
  coupon: (code: string) => string
  delivery: string
  otherFees: string
  items: string
  numberOfItems: string
  checkOut: string
  skippedItems: (count: number) => string
  statusUpdated: string
  status: string
  statuses: Record<OrderStatus, string>
  /** The buttons on a collection's product cards. */
  collection: { view: string; buy: string; similar: string }
  /** The reply to a product search by message. */
  productSearch: { found: string; view: string }
}

export const CUSTOMER_MESSAGE_STRINGS: Record<
  CustomerMessageLanguage,
  CustomerMessageStrings
> = {
  en: {
    thanks: (name) =>
      `${name}, thank you for placing your order 😀\nI will send you notifications about the status of your order.`,
    name: "Name",
    email: "Email",
    phone: "Phone",
    address: "Address",
    pickup: "Pickup in the store",
    date: "Date",
    payment: "Payment",
    cod: "Cash on delivery",
    card: "Card",
    paid: "Paid",
    refunded: "Your payment has been refunded.",
    paymentExpired:
      "We did not receive your payment in time, so the order was cancelled.",
    total: "Total",
    subtotal: "Subtotal",
    discount: "Discount",
    coupon: (code) => `Coupon (${code})`,
    delivery: "Delivery",
    otherFees: "Other fees",
    items: "Items",
    numberOfItems: "Number of items",
    checkOut: "CHECK OUT",
    skippedItems: (count) =>
      count === 1
        ? "1 item is not sold in this store and was left out."
        : `${count} items are not sold in this store and were left out.`,
    statusUpdated: "The status of your order has been updated.",
    status: "Status",
    statuses: {
      pending: "Not processed",
      accepted: "Processing",
      shipped: "Shipped",
      concluded: "Completed",
      cancelled: "Cancelled",
    },
    collection: { view: "View", buy: "Buy", similar: "Similar" },
    productSearch: { found: "Here is what we found:", view: "View products" },
  },
  vi: {
    thanks: (name) =>
      `${name}, cảm ơn bạn đã đặt hàng 😀\nMình sẽ báo bạn mỗi khi đơn hàng đổi trạng thái.`,
    name: "Tên",
    email: "Email",
    phone: "Điện thoại",
    address: "Địa chỉ",
    pickup: "Nhận tại cửa hàng",
    date: "Ngày",
    payment: "Thanh toán",
    cod: "Thanh toán khi nhận hàng",
    card: "Thẻ",
    paid: "Đã thanh toán",
    refunded: "Khoản thanh toán của bạn đã được hoàn lại.",
    paymentExpired:
      "Chúng tôi chưa nhận được thanh toán đúng hạn nên đơn hàng đã bị hủy.",
    total: "Tổng cộng",
    subtotal: "Tạm tính",
    discount: "Giảm giá",
    coupon: (code) => `Mã giảm giá (${code})`,
    delivery: "Phí giao hàng",
    otherFees: "Phí khác",
    items: "Sản phẩm",
    numberOfItems: "Số món",
    checkOut: "ĐẶT HÀNG",
    skippedItems: (count) =>
      `${count} món không bán ở cửa hàng này nên đã được bỏ ra.`,
    statusUpdated: "Trạng thái đơn hàng của bạn đã được cập nhật.",
    status: "Trạng thái",
    statuses: {
      pending: "Chưa xử lý",
      accepted: "Đang xử lý",
      shipped: "Đang giao",
      concluded: "Hoàn thành",
      cancelled: "Đã hủy",
    },
    collection: { view: "Xem", buy: "Mua", similar: "Tương tự" },
    productSearch: {
      found: "Đây là các sản phẩm phù hợp:",
      view: "Xem sản phẩm",
    },
  },
}
