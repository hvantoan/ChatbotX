import {
  type Context,
  contentTypes,
  type IncomingAttachment,
  type IncomingContact,
  type IncomingMessage,
  messageTypes,
  type ReceivedMessageResult,
} from "@inboxos.io/sdk"
import {
  type ZaloPersonalAuthValue,
  type ZaloPersonalWebhookPayload,
  zaloPersonalWebhookPayloadSchema,
} from "../../schema"

export const GROUP_THREAD_PREFIX = "group:"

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

export const receiveMessage = ({
  data,
}: {
  ctx: Context<ZaloPersonalAuthValue>
  data: {
    integrationType: string
    integrationIdentifier: string
    payload: unknown
  }
}): Promise<ReceivedMessageResult> => {
  const payload = zaloPersonalWebhookPayloadSchema.parse(data.payload)

  const attachments: IncomingAttachment[] = payload.attachments.map(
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

  const incomingMessage: IncomingMessage = {
    sourceId: payload.messageId,
    messageType: payload.isSelf
      ? messageTypes.enum.outgoing
      : messageTypes.enum.incoming,
    text:
      payload.threadType === "group" && payload.text
        ? `[${payload.senderName}] ${payload.text}`
        : payload.text || undefined,
    contentType: contentTypes.enum.text,
    attachments,
  }

  const avatar = payload.threadAvatar ?? payload.senderAvatar
  const contact: IncomingContact = {
    sourceId: toContactSourceId(payload.threadType, payload.threadId),
    firstName: resolveContactName(payload),
    ...(avatar ? { avatar } : {}),
  }

  return Promise.resolve({
    message: incomingMessage,
    contact,
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    ...(payload.timestamp > 0
      ? { occurredAt: new Date(payload.timestamp) }
      : {}),
    // Store only: a history import and an echo of the account's own message
    // both persist the row and nothing else. In particular a self message
    // must never start a keyword/flow/bot reply, and creating a contact from
    // it must not fire `newContact` triggers. Only the import is historical
    // evidence: a live self echo still counts as staff activity happening now.
    ...(payload.isHistorySync || payload.isSelf
      ? { suppressAutomation: true }
      : {}),
    ...(payload.isHistorySync ? { isHistoryIngest: true } : {}),
  })
}
