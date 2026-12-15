import {
  startZaloPersonalGatewaySession,
  ZaloPersonalAPIException,
  zaloGroupSnapshotSchema,
} from "@inboxos.io/integration-zalo-personal"
import { z } from "zod"
import { logger } from "@/lib/log"
import { getBrokerOrigin } from "@/lib/oauth-broker"

const getGatewayUrl = (): string =>
  process.env.ZALO_PERSONAL_GATEWAY_URL ?? "http://localhost:3220"

const getGatewayToken = (): string =>
  process.env.ZALO_PERSONAL_GATEWAY_TOKEN ?? ""

const TRAILING_SLASHES = /\/+$/

// The message can reach the user; the gateway URL, the request path and the
// response body are infrastructure detail and stay in the log.
const UNREACHABLE_MESSAGE =
  "The Zalo Personal Gateway is unreachable right now. Retry in a minute; if it keeps failing, check that the gateway is running."

async function callGateway<T>(
  path: string,
  options: { method?: "GET" | "POST"; body?: unknown },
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
    // No HTTP status means the gateway is unreachable (wrong
    // ZALO_PERSONAL_GATEWAY_URL, container-only hostname, process down), which
    // the user has to fix differently from a session problem. Which one it is
    // goes to the log, not to the caller.
    logger.error({ err, baseUrl, path }, "Zalo Personal Gateway unreachable")
    throw new ZaloPersonalAPIException(UNREACHABLE_MESSAGE, 502)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "")
    // Thrown as the integration's own exception so the server action returns a
    // client-facing reason instead of a generic server error.
    logger.error(
      { baseUrl, path, status: res.status, body: text },
      "Zalo Personal Gateway returned an error",
    )
    throw new ZaloPersonalAPIException(
      `Zalo Personal Gateway error (${res.status})`,
      res.status,
      parseGatewayErrorMeta(text),
    )
  }

  const json: unknown = await res.json()
  return schema.parse(json)
}

const qrStatusSchema = z.object({
  sessionId: z.string(),
  status: z.enum(["pending", "scanned", "confirmed", "expired", "error"]),
  scannedUser: z
    .object({
      displayName: z.string(),
      avatar: z.string().optional(),
    })
    .optional(),
  credentials: z
    .object({
      imei: z.string(),
      cookie: z.unknown(),
      userAgent: z.string(),
      zaloUid: z.string(),
      displayName: z.string(),
      avatar: z.string().optional(),
    })
    .optional(),
  error: z.string().optional(),
})

export type ZaloPersonalQrStatus = z.infer<typeof qrStatusSchema>

export const zaloPersonalGateway = {
  startQr: (proxyUrl?: string) =>
    callGateway(
      "/qr/start",
      {
        method: "POST",
        body: proxyUrl ? { proxyUrl } : {},
      },
      z.object({
        sessionId: z.string(),
        status: z.enum(["pending", "scanned", "confirmed", "expired", "error"]),
        qrImageBase64: z.string(),
      }),
    ),

  getQrStatus: (sessionId: string) =>
    callGateway(
      `/qr/status?sessionId=${encodeURIComponent(sessionId)}`,
      { method: "GET" },
      qrStatusSchema,
    ),

  verifyCredentials: (input: {
    credentials: { imei: string; cookie: unknown; userAgent: string }
    proxyUrl?: string
  }) =>
    callGateway(
      "/accounts/verify",
      { method: "POST", body: input },
      z.object({
        zaloUid: z.string(),
        displayName: z.string(),
        avatar: z.string().optional(),
      }),
    ),

  startAccount: (input: {
    integrationId: string
    zaloUid: string
    credentials: { imei: string; cookie: unknown; userAgent: string }
    webhookSecret: string
    proxyUrl?: string
  }) =>
    // Shared with the worker's session restore, so the webhook URL is built in
    // one place. The origin must match what the worker passes (broker origin,
    // falling back to the builder URL); a session registered elsewhere posts
    // inbound messages at a host the gateway's targets do not serve.
    startZaloPersonalGatewaySession({ ...input, origin: getBrokerOrigin() }),

  getAccountStatus: (zaloUid: string) =>
    callGateway(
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

  stopAccount: (zaloUid: string) =>
    callGateway(
      "/accounts/stop",
      { method: "POST", body: { zaloUid } },
      z.object({ ok: z.boolean() }),
    ),

  listFriends: (zaloUid: string) =>
    callGateway(
      `/accounts/${encodeURIComponent(zaloUid)}/friends`,
      { method: "GET" },
      z.object({
        friends: z.array(
          z.object({
            userId: z.string(),
            displayName: z.string(),
            avatar: z.string().optional(),
            phoneNumber: z.string().optional(),
          }),
        ),
      }),
    ),

  listGroups: (zaloUid: string) =>
    callGateway(
      `/accounts/${encodeURIComponent(zaloUid)}/groups`,
      { method: "GET" },
      z.object({
        groups: z.array(
          z.object({
            groupId: z.string(),
            name: z.string(),
            avatar: z.string().optional(),
          }),
        ),
      }),
    ),

  syncAccount: (zaloUid: string) =>
    callGateway(
      `/accounts/${encodeURIComponent(zaloUid)}/sync`,
      { method: "POST" },
      z.object({ ok: z.boolean() }),
    ),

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
    return callGateway(
      `/accounts/${encodeURIComponent(zaloUid)}/groups/${encodeURIComponent(groupId)}/members${suffix}`,
      { method: "GET" },
      zaloGroupSnapshotSchema,
    )
  },
}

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
