import type { BaseConfig, CustomAuthValue } from "@inboxos.io/sdk"
import { z } from "zod"

export const zaloPersonalGroupReplyConfigSchema = z.object({
  mode: z.enum(["all", "mentions", "allowlist", "disabled"]),
  allowedGroupIds: z.array(z.string()).optional(),
})
export type ZaloPersonalGroupReplyConfig = z.infer<
  typeof zaloPersonalGroupReplyConfigSchema
>

export type ZaloPersonalConfig = BaseConfig & {
  zaloUid?: string
  webhookSecret?: string
  groupReplyConfig?: ZaloPersonalGroupReplyConfig
  stateParams?: {
    workspaceId: string
  }
}

export type ZaloPersonalAuthValue = CustomAuthValue & {
  zaloUid: string
  proxyUrl?: string
  webhookSecret?: string
  encryptedCredentials?: unknown
}

export type ZaloPersonalActions = Record<string, never>

export const zaloPersonalWebhookAttachmentSchema = z.object({
  type: z.enum(["image", "video", "audio", "file"]),
  url: z.string(),
  name: z.string().optional(),
})
export type ZaloPersonalWebhookAttachment = z.infer<
  typeof zaloPersonalWebhookAttachmentSchema
>

export const zaloPersonalWebhookMentionSchema = z.object({
  uid: z.string(),
  pos: z.number(),
  len: z.number(),
  type: z.number().optional(),
})
export type ZaloPersonalWebhookMention = z.infer<
  typeof zaloPersonalWebhookMentionSchema
>

const sanitizeWebhookMentions = (
  values: unknown[],
): ZaloPersonalWebhookMention[] => {
  const mentions: ZaloPersonalWebhookMention[] = []
  for (const value of values) {
    if (!value || typeof value !== "object") {
      continue
    }
    const mention = value as Record<string, unknown>
    if (typeof mention.uid !== "string") {
      continue
    }
    const pos = mention.pos
    if (typeof pos !== "number") {
      continue
    }
    if (!Number.isSafeInteger(pos)) {
      continue
    }
    if (pos < 0) {
      continue
    }
    const len = mention.len
    if (typeof len !== "number") {
      continue
    }
    if (!Number.isSafeInteger(len)) {
      continue
    }
    if (len <= 0) {
      continue
    }
    mentions.push({
      uid: mention.uid,
      pos,
      len,
      ...(typeof mention.type === "number" && Number.isFinite(mention.type)
        ? { type: mention.type }
        : {}),
    })
  }
  return mentions
}

export const zaloPersonalWebhookPayloadSchema = z.object({
  /**
   * Kênh dùng chung một webhook cho tin nhắn và sự kiện nhóm. Trường này vắng
   * mặt ở payload tin nhắn cũ, nên `"message"` được chấp nhận như mặc định.
   */
  eventType: z.literal("message").optional(),
  zaloUid: z.string().min(1),
  integrationId: z.string().min(1),
  threadId: z.string().min(1),
  threadType: z.enum(["user", "group"]),
  senderId: z.string().min(1),
  senderName: z.string(),
  messageId: z.string().min(1),
  text: z.string(),
  attachments: z.array(zaloPersonalWebhookAttachmentSchema),
  isMentionedMe: z.boolean(),
  isSelf: z.boolean(),
  timestamp: z.number(),
  isHistorySync: z.boolean().optional(),
  threadName: z.string().optional(),
  threadAvatar: z.string().optional(),
  senderAvatar: z.string().optional(),
  mentions: z.array(z.unknown()).transform(sanitizeWebhookMentions).optional(),
})
export type ZaloPersonalWebhookPayload = z.infer<
  typeof zaloPersonalWebhookPayloadSchema
>

/**
 * Sự kiện nhóm Zalo được gateway chuyển tiếp. `reconnect` là tín hiệu tổng hợp
 * do gateway phát khi một phiên kết nối lại (có thể đã bỏ lỡ sự kiện), không
 * phải sự kiện của zca-js.
 */
export const zaloPersonalGroupEventTypeSchema = z.enum([
  "join",
  "leave",
  "remove_member",
  "block_member",
  "add_admin",
  "remove_admin",
  "update",
  "update_avatar",
  "join_request",
  "reconnect",
  "other",
])
export type ZaloPersonalGroupEventType = z.infer<
  typeof zaloPersonalGroupEventTypeSchema
>

export const zaloPersonalGroupEventMemberSchema = z.object({
  uid: z.string().min(1),
  displayName: z.string().optional(),
  avatar: z.string().optional(),
})
export type ZaloPersonalGroupEventMember = z.infer<
  typeof zaloPersonalGroupEventMemberSchema
>

export const zaloPersonalGroupEventPayloadSchema = z.object({
  eventType: z.literal("group_event"),
  zaloUid: z.string().min(1),
  integrationId: z.string().min(1),
  type: zaloPersonalGroupEventTypeSchema,
  groupId: z.string().min(1).optional(),
  groupName: z.string().optional(),
  avatar: z.string().optional(),
  creatorId: z.string().optional(),
  updateMembers: z.array(zaloPersonalGroupEventMemberSchema).default([]),
  actorUid: z.string().optional(),
  isSelfActor: z.boolean().optional(),
  /** Milisecond theo Zalo; thiếu thì gateway ghi thời điểm nhận. */
  time: z.number(),
  sourceId: z.string().optional(),
  version: z.string().optional(),
})
export type ZaloPersonalGroupEventPayload = z.infer<
  typeof zaloPersonalGroupEventPayloadSchema
>

/**
 * Kiểm tra xem một tin nhắn nhóm có được phép kích hoạt tự động trả lời hay
 * không. Tin nhắn vẫn được lưu vào Inbox dù hàm này trả về `false`.
 */
export function shouldProcessGroupMessage(
  payload: ZaloPersonalWebhookPayload,
  groupReplyConfig?: ZaloPersonalGroupReplyConfig,
): boolean {
  if (payload.threadType !== "group") {
    return true
  }

  const mode = groupReplyConfig?.mode ?? "all"
  switch (mode) {
    case "disabled":
      return false
    case "mentions":
      return payload.isMentionedMe
    case "allowlist":
      return (groupReplyConfig?.allowedGroupIds ?? []).includes(
        payload.threadId,
      )
    default:
      return true
  }
}
