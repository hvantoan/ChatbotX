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
  mentions: z
    .array(z.unknown())
    .transform(sanitizeWebhookMentions)
    .optional(),
})
export type ZaloPersonalWebhookPayload = z.infer<
  typeof zaloPersonalWebhookPayloadSchema
>
