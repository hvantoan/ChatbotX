import {
  type Context,
  contentTypes,
  type IncomingAttachment,
  type IncomingContact,
  type IncomingMessage,
  messageTypes,
  type ReceivedMessageResult,
} from "@inboxos.io/sdk"
import { logger } from "../../lib/logger"
import {
  shouldProcessGroupMessage,
  type ZaloPersonalAuthValue,
  type ZaloPersonalGroupReplyConfig,
  type ZaloPersonalWebhookAttachment,
  type ZaloPersonalWebhookMention,
  type ZaloPersonalWebhookPayload,
  zaloPersonalGroupReplyConfigSchema,
  zaloPersonalWebhookPayloadSchema,
} from "../../schema"

export const GROUP_THREAD_PREFIX = "group:"

type ZaloGroupSenderKind = "member" | "self" | "system"

type ZaloGroupContentAttributes = {
  zaloGroup: {
    sender: {
      uid: string
      name: string
      avatar?: string
      isSelf: boolean
      kind: ZaloGroupSenderKind
    }
    mentions: Array<{
      uid: string
      pos: number
      len: number
      isAll: boolean
      isMe: boolean
    }>
  }
}

const SYSTEM_SENDER_IDS = new Set(["", "0"])

function buildGroupContentAttributes(input: {
  payload: ZaloPersonalWebhookPayload
  storedText: string | undefined
  zaloUid: string
}): ZaloGroupContentAttributes | undefined {
  const { payload, storedText, zaloUid } = input
  if (payload.threadType !== "group") {
    return
  }
  const senderUid = payload.senderId
  let kind: ZaloGroupSenderKind = "member"
  if (SYSTEM_SENDER_IDS.has(senderUid.trim())) {
    kind = "system"
  } else if (payload.isSelf) {
    kind = "self"
  }
  const prefixLength = payload.text ? `[${payload.senderName}] `.length : 0
  const storedLength = storedText?.length ?? 0
  const payloadMentions: ZaloPersonalWebhookMention[] = payload.mentions ?? []
  const mentions = payloadMentions.flatMap((mention) => {
    if (!Number.isSafeInteger(mention.pos)) {
      return []
    }
    const len = mention.len
    if (!Number.isSafeInteger(len)) {
      return []
    }
    const pos = mention.pos + prefixLength
    if (pos < 0) {
      return []
    }
    if (len <= 0) {
      return []
    }
    if (pos + len > storedLength) {
      return []
    }
    return [
      {
        uid: mention.uid,
        pos,
        len,
        isAll: mention.uid === "-1",
        isMe: mention.uid === zaloUid,
      },
    ]
  })
  return {
    zaloGroup: {
      sender: {
        uid: senderUid,
        name: payload.senderName,
        ...(payload.senderAvatar ? { avatar: payload.senderAvatar } : {}),
        isSelf: payload.isSelf,
        kind,
      },
      mentions,
    },
  }
}

export function toContactSourceId(
  threadType: "user" | "group",
  threadId: string,
): string {
  return threadType === "group" ? `${GROUP_THREAD_PREFIX}${threadId}` : threadId
}

const MIME_BY_TYPE: Record<"image" | "video" | "audio" | "file", string> = {
  image: "image/jpeg",
  video: "video/mp4",
  audio: "audio/mpeg",
  file: "application/octet-stream",
}

/**
 * Display name for the contact/conversation a payload belongs to.
 *
 * A self message's `senderName` is the account owner, not the other party, so
 * it is never used as the fallback: naming the new contact after the owner
 * would put the owner's name on the customer. The gateway enriches
 * `threadName` for live self 1-1 messages; the thread id is the safe fallback.
 */
function resolveContactName(payload: ZaloPersonalWebhookPayload): string {
  if (payload.threadName) {
    return payload.threadName
  }
  if (payload.threadType === "group") {
    return `Group ${payload.threadId}`
  }
  return payload.isSelf ? payload.threadId : payload.senderName
}

/**
 * Phân tích `groupReplyConfig` từ DB theo hướng fail-closed: vắng mặt
 * (`null`/`undefined`) dùng mặc định `"all"`, còn giá trị không hợp lệ thì
 * ghi cảnh báo và trả `null` để chặn tự động trả lời tin nhắn nhóm.
 */
function resolveGroupReplyConfig(
  raw: unknown,
  zaloUid: string,
): ZaloPersonalGroupReplyConfig | null | undefined {
  if (raw === null || raw === undefined) {
    return
  }
  const parsed = zaloPersonalGroupReplyConfigSchema.safeParse(raw)
  if (!parsed.success) {
    logger.warn(
      { err: parsed.error, zaloUid },
      "Invalid Zalo Personal groupReplyConfig; suppressing group auto-reply",
    )
    return null
  }
  return parsed.data
}

export const receiveMessage = ({
  ctx,
  data,
}: {
  ctx: Context<ZaloPersonalAuthValue, { groupReplyConfig?: unknown }>
  data: {
    integrationType: string
    integrationIdentifier: string
    payload: unknown
  }
}): Promise<ReceivedMessageResult> => {
  const payload: ZaloPersonalWebhookPayload =
    zaloPersonalWebhookPayloadSchema.parse(data.payload)

  const payloadAttachments: ZaloPersonalWebhookAttachment[] =
    payload.attachments
  const attachments: IncomingAttachment[] = payloadAttachments.map(
    (att, idx) => ({
      sourceId: `${payload.messageId}:${idx}`,
      fileType: att.type,
      mimeType: MIME_BY_TYPE[att.type],
      originPath: att.url,
      size: 0,
      url: att.url,
      ...(att.name ? { name: att.name } : {}),
    }),
  )

  const storedText =
    payload.threadType === "group" && payload.text
      ? `[${payload.senderName}] ${payload.text}`
      : payload.text || undefined
  const groupContentAttributes = buildGroupContentAttributes({
    payload,
    storedText,
    zaloUid: ctx.auth?.zaloUid ?? payload.zaloUid,
  })

  const incomingMessage: IncomingMessage = {
    sourceId: payload.messageId,
    messageType: payload.isSelf
      ? messageTypes.enum.outgoing
      : messageTypes.enum.incoming,
    text: storedText,
    contentType: contentTypes.enum.text,
    attachments,
    ...(groupContentAttributes
      ? { contentAttributes: groupContentAttributes }
      : {}),
  }

  const avatar = payload.threadAvatar ?? payload.senderAvatar
  const contact: IncomingContact = {
    sourceId: toContactSourceId(payload.threadType, payload.threadId),
    firstName: resolveContactName(payload),
    ...(avatar ? { avatar } : {}),
  }

  const zaloUid = ctx.auth?.zaloUid ?? payload.zaloUid
  const groupReplyConfig = resolveGroupReplyConfig(
    ctx.integrationDetail?.groupReplyConfig,
    zaloUid,
  )
  const isGroupAutoReplyBlocked =
    !(payload.isSelf || payload.isHistorySync) &&
    (groupReplyConfig === null
      ? payload.threadType === "group"
      : !shouldProcessGroupMessage(payload, groupReplyConfig))

  return Promise.resolve({
    message: incomingMessage,
    contact,
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    ...(payload.timestamp > 0
      ? { occurredAt: new Date(payload.timestamp) }
      : {}),
    ...(payload.isHistorySync || payload.isSelf || isGroupAutoReplyBlocked
      ? { suppressAutomation: true }
      : {}),
    ...(payload.isHistorySync ? { isHistoryIngest: true } : {}),
    ...(isGroupAutoReplyBlocked ? { isQuietDelivery: true } : {}),
  })
}
