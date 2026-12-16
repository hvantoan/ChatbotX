import type { HandleRequestProps } from "@inboxos.io/sdk"
import { timingSafeStringEqual } from "@inboxos.io/utils/crypto"
import { ZaloPersonalWebhookException } from "../exception"
import { logger } from "../lib/logger"
import {
  type ZaloPersonalConfig,
  type ZaloPersonalGroupReplyConfig,
  type ZaloPersonalWebhookPayload,
  zaloPersonalGroupEventPayloadSchema,
  zaloPersonalWebhookPayloadSchema,
} from "../schema"

async function computeHmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload),
  )
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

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

/**
 * Sự kiện nhóm đi cùng webhook với tin nhắn nhưng tuyệt đối không qua bộ lọc
 * trả lời nhóm: dữ liệu thành viên phải đúng kể cả khi tự động trả lời đang tắt.
 * Trả `null` khi body không phải sự kiện nhóm để luồng tin nhắn xử lý tiếp.
 */
async function routeGroupEvent(props: {
  body: unknown
  config: ZaloPersonalConfig
  queue: HandleRequestProps<ZaloPersonalConfig>["queue"]
}): Promise<string | null> {
  if (
    !props.body ||
    typeof props.body !== "object" ||
    (props.body as { eventType?: unknown }).eventType !== "group_event"
  ) {
    return null
  }
  const zaloUid = props.config.zaloUid
  if (!zaloUid) {
    logger.warn({}, "Dropped a Zalo Personal group event with no account")
    return "ok"
  }
  const parsed = zaloPersonalGroupEventPayloadSchema.safeParse(props.body)
  if (!parsed.success) {
    logger.warn(
      { err: parsed.error, zaloUid },
      "Dropped a malformed Zalo Personal group event",
    )
    return "ok"
  }
  await props.queue?.add("zaloPersonalGroupEvent", {
    type: "zaloPersonalGroupEvent",
    data: {
      integrationType: "zalo_personal",
      integrationIdentifier: zaloUid,
      payload: parsed.data,
    },
  })
  return "ok"
}

export const webhookHandler = async (
  props: HandleRequestProps<ZaloPersonalConfig>,
): Promise<string> => {
  const { req, config, queue } = props
  const body = await req.text()
  if (!body) {
    throw new ZaloPersonalWebhookException("Empty webhook payload")
  }

  // Fail closed: without a secret the payload is unverifiable, and accepting
  // it would let anyone who learns the webhook URL forge messages.
  if (!config.webhookSecret) {
    throw new ZaloPersonalWebhookException("Missing webhook secret")
  }
  const presentedSig = req.headers.get("X-Zalo-Personal-Signature")
  const expectedSig = await computeHmacSha256Hex(config.webhookSecret, body)
  if (!(presentedSig && timingSafeStringEqual(presentedSig, expectedSig))) {
    throw new ZaloPersonalWebhookException("Invalid webhook signature")
  }

  let parsedBody: unknown
  try {
    parsedBody = JSON.parse(body)
  } catch {
    throw new ZaloPersonalWebhookException("Unreadable webhook payload")
  }

  const groupEventResult = await routeGroupEvent({
    body: parsedBody,
    config,
    queue,
  })
  if (groupEventResult !== null) {
    return groupEventResult
  }

  const payload = zaloPersonalWebhookPayloadSchema.parse(parsedBody)
  // A self message is the account's own send seen from another device (or a
  // send ChatbotX made, echoed back). It is routed to `incomingMessageEcho`
  // like a history self message: stored as outgoing, never treated as contact
  // input. The group reply filter below governs whether to ANSWER a group, so
  // it must not drop the account's own messages from the transcript.
  const isSelfMessage = payload.isSelf

  if (
    !(
      isSelfMessage ||
      payload.isHistorySync ||
      shouldProcessGroupMessage(payload, config.groupReplyConfig)
    )
  ) {
    return "ok"
  }

  const jobType = isSelfMessage ? "incomingMessageEcho" : "incomingMessage"

  await queue?.add(jobType, {
    type: jobType,
    data: {
      integrationType: "zalo_personal",
      integrationIdentifier: config.zaloUid ?? payload.zaloUid,
      payload,
    },
  })

  return "ok"
}
