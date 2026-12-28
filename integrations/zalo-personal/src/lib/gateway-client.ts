import { z } from "zod"
import { ZaloPersonalAPIException } from "../exception"
import { logger } from "./logger"

const getGatewayUrl = (): string =>
  process.env.ZALO_PERSONAL_GATEWAY_URL ?? "http://localhost:3220"

const getGatewayToken = (): string =>
  process.env.ZALO_PERSONAL_GATEWAY_TOKEN ?? ""

const TRAILING_SLASHES = /\/+$/

/**
 * The URL the gateway posts a session's messages to. Builder (connect) and
 * worker (session restore) both register it, so it is built in one place
 * from the caller's public origin.
 */
export function buildZaloPersonalWebhookUrl(
  origin: string,
  zaloUid: string,
): string {
  const url = new URL("/integrations/zalo_personal/webhook", origin)
  url.searchParams.set("zaloUid", zaloUid)
  return url.toString()
}

const SESSION_NOT_CONNECTED_CODE = "session_not_connected"

function parseGatewayErrorMeta(
  text: string,
): { retryAfterSeconds?: number; refreshCooldownUntil?: string } | undefined {
  try {
    const parsed = JSON.parse(text) as {
      retryAfterSeconds?: unknown
      refreshCooldownUntil?: unknown
    }
    const retryAfterSeconds =
      typeof parsed.retryAfterSeconds === "number"
        ? parsed.retryAfterSeconds
        : undefined
    const refreshCooldownUntil =
      typeof parsed.refreshCooldownUntil === "string"
        ? parsed.refreshCooldownUntil
        : undefined
    if (retryAfterSeconds === undefined && refreshCooldownUntil === undefined) {
      return
    }
    return {
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      ...(refreshCooldownUntil === undefined ? {} : { refreshCooldownUntil }),
    }
  } catch {
    return
  }
}

const zaloGroupMemberSchema = z.object({
  uid: z.string(),
  displayName: z.string(),
  zaloName: z.string(),
  avatar: z.string().optional(),
  role: z.enum(["owner", "admin", "member"]),
})

export type ZaloGroupMember = z.infer<typeof zaloGroupMemberSchema>

const zaloGroupSchema = z.object({
  groupId: z.string(),
  name: z.string(),
  avatar: z.string().optional(),
  totalMember: z.number().int().nonnegative(),
  returnedCount: z.number().int().nonnegative(),
  isTruncated: z.boolean(),
  creatorId: z.string().optional(),
  adminIds: z.array(z.string()),
})

export const zaloGroupSnapshotSchema = z.object({
  group: zaloGroupSchema,
  members: z.array(zaloGroupMemberSchema),
})
export type ZaloGroupSnapshot = z.infer<typeof zaloGroupSnapshotSchema>

// Messages here reach an end user (a server action or API response), so they
// stay free of the gateway's internal URL and of dev-only hints; the details go
// to the server log instead.
const NOT_CONNECTED_MESSAGE =
  "Zalo Personal is not connected on the gateway: the channel's session is gone. Retry in a minute, or disconnect and reconnect the channel to log in again."

const UNREACHABLE_MESSAGE =
  "The Zalo Personal Gateway is unreachable right now. Retry in a minute; if it keeps failing, check that the gateway is running."

async function gatewayFetch<T>(
  path: string,
  options: {
    method?: "GET" | "POST"
    body?: unknown
  },
  schema: z.ZodType<T>,
): Promise<T> {
  const baseUrl = getGatewayUrl().replace(TRAILING_SLASHES, "")
  const token = getGatewayToken()
  let res: Response
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    })
  } catch (err) {
    // A connection failure carries no HTTP status, so callers cannot tell an
    // unreachable gateway (wrong ZALO_PERSONAL_GATEWAY_URL, container-only
    // hostname, process down) from a session problem. The URL and the cause
    // are infrastructure detail: log them, do not hand them to the user.
    logger.error({ err, baseUrl, path }, "Zalo Personal Gateway is unreachable")
    throw new ZaloPersonalAPIException(UNREACHABLE_MESSAGE, 502)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "")
    if (res.status === 409 && text.includes(SESSION_NOT_CONNECTED_CODE)) {
      throw new ZaloPersonalAPIException(NOT_CONNECTED_MESSAGE, 409)
    }
    // The gateway's own body can quote internal detail; keep it in the log.
    logger.error(
      { baseUrl, path, status: res.status, body: text },
      "Zalo Personal Gateway returned an error",
    )
    const meta = parseGatewayErrorMeta(text)
    throw new ZaloPersonalAPIException(
      `Zalo Personal Gateway error (${res.status})`,
      res.status,
      meta,
    )
  }

  const json: unknown = await res.json()
  return schema.parse(json)
}

export const gatewayClient = {
  sendMessage: (input: {
    zaloUid: string
    threadId: string
    threadType: "user" | "group"
    text?: string
    attachments?: Array<{
      url: string
      filename: string
      fileType: "image" | "video" | "audio" | "file"
    }>
  }) =>
    gatewayFetch(
      "/messages/send",
      { method: "POST", body: input },
      z.object({ messageIds: z.array(z.string()) }),
    ),

  sendTyping: (input: {
    zaloUid: string
    threadId: string
    threadType: "user" | "group"
  }) =>
    gatewayFetch(
      "/messages/typing",
      { method: "POST", body: input },
      z.object({ ok: z.boolean() }),
    ),

  getAccountStatus: (zaloUid: string) =>
    gatewayFetch(
      `/accounts/${encodeURIComponent(zaloUid)}/status`,
      { method: "GET" },
      z.object({
        zaloUid: z.string(),
        tracked: z.boolean().optional(),
        state: z.enum(["connecting", "connected", "disconnected", "error"]),
        reconnectAttempts: z.number(),
        lastError: z.string().optional(),
      }),
    ),

  startAccount: (input: {
    integrationId: string
    zaloUid: string
    credentials: { imei: string; cookie: unknown; userAgent: string }
    webhookUrl: string
    webhookSecret: string
    proxyUrl?: string
  }) =>
    gatewayFetch(
      "/accounts/start",
      { method: "POST", body: input },
      z.object({
        zaloUid: z.string(),
        state: z.enum(["connecting", "connected", "disconnected", "error"]),
      }),
    ),

  stopAccount: (zaloUid: string) =>
    gatewayFetch(
      "/accounts/stop",
      { method: "POST", body: { zaloUid } },
      z.object({ ok: z.boolean() }),
    ),

  syncAccount: (zaloUid: string) =>
    gatewayFetch(
      `/accounts/${encodeURIComponent(zaloUid)}/sync`,
      { method: "POST" },
      z.object({ ok: z.boolean() }),
    ),

  /**
   * Every member of one Zalo group, with the display name and the real Zalo
   * name Zalo holds for each. Used to match names coming from an external
   * source (a Sheet) against the group's actual members.
   */
  getGroupMembers: (
    zaloUid: string,
    groupId: string,
    options?: { refresh?: boolean; priority?: "interactive" | "background" },
  ) => {
    const query = new URLSearchParams()
    if (options?.refresh) {
      query.set("refresh", "true")
    }
    if (options?.priority) {
      query.set("priority", options.priority)
    }
    const suffix = query.size > 0 ? `?${query.toString()}` : ""
    return gatewayFetch(
      `/accounts/${encodeURIComponent(zaloUid)}/groups/${encodeURIComponent(groupId)}/members${suffix}`,
      { method: "GET" },
      zaloGroupSnapshotSchema,
    )
  },
}

export type StartZaloPersonalSessionInput = {
  integrationId: string
  zaloUid: string
  credentials: { imei: string; cookie: unknown; userAgent: string }
  webhookSecret: string
  proxyUrl?: string
  /**
   * Origin the gateway posts inbound messages to: the broker origin when one
   * is configured, the builder origin otherwise. Each app passes its own
   * validated value; the worker and the builder must agree on it.
   */
  origin: string
}

/**
 * Registers a session on the gateway. Shared by the connect path (builder),
 * the sync self-heal (builder) and session restore (worker) so every caller
 * registers the same webhook URL, credentials and secret.
 */
export function startZaloPersonalGatewaySession(
  input: StartZaloPersonalSessionInput,
) {
  return gatewayClient.startAccount({
    integrationId: input.integrationId,
    zaloUid: input.zaloUid,
    credentials: input.credentials,
    webhookUrl: buildZaloPersonalWebhookUrl(input.origin, input.zaloUid),
    webhookSecret: input.webhookSecret,
    ...(input.proxyUrl ? { proxyUrl: input.proxyUrl } : {}),
  })
}
