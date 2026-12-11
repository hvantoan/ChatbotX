const strings = {
  en: {
    newMessage: "New message",
    sharedLocation: "Shared a location",
    sentLink: "Sent a link",
    sentAttachment: "Sent an attachment",
    sentAttachments: (count: number) => `Sent ${count} attachments`,
    assignedConversation: "You were assigned a conversation",
    newOrder: (number: number) => `New order #${number}`,
  },
  vi: {
    newMessage: "Tin nhắn mới",
    sharedLocation: "Đã chia sẻ vị trí",
    sentLink: "Đã gửi một liên kết",
    sentAttachment: "Đã gửi một tệp đính kèm",
    sentAttachments: (count: number) => `Đã gửi ${count} tệp đính kèm`,
    assignedConversation: "Bạn đã được gán một cuộc trò chuyện",
    newOrder: (number: number) => `Đơn hàng mới #${number}`,
  },
} as const

type Locale = keyof typeof strings

const resolveLocale = (language: string | undefined): Locale =>
  language && language in strings ? (language as Locale) : "en"

export const t = (language: string | undefined) =>
  strings[resolveLocale(language)]
