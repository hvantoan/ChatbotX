import { createHmac } from "node:crypto"
import {
  type API,
  CloseReason,
  type Credentials,
  type GroupMessage,
  type Message,
  ThreadType,
  type UserMessage,
  Zalo,
} from "zca-js"
import type { LockHandle, RedisListenerLock } from "./lock"
import { logger } from "./logger"
import { createProxyAgent, createProxyFetch } from "./proxy"

export type AccountCredentials = {
  imei: string
  cookie: Credentials["cookie"]
  userAgent: string
}

export type StartAccountInput = {
  integrationId: string
  zaloUid: string
  credentials: AccountCredentials
  proxyUrl?: string
  webhookUrl: string
  webhookSecret?: string
}

export type AccountConnectionState =
  | "connecting"
  | "connected"
  | "disconnected"
  | "error"

export type NormalizedWebhookAttachment = {
  type: "image" | "video" | "audio" | "file"
  url: string
  name?: string
}

export type NormalizedWebhookPayload = {
  zaloUid: string
  integrationId: string
  threadId: string
  threadType: "user" | "group"
  senderId: string
  senderName: string
  messageId: string
  text: string
  attachments: NormalizedWebhookAttachment[]
  isMentionedMe: boolean
  isSelf: boolean
  timestamp: number
  isHistorySync?: boolean
  threadName?: string
  threadAvatar?: string
  senderAvatar?: string
}

export type ZaloFriend = {
  userId: string
  displayName: string
  avatar?: string
  phoneNumber?: string
}

export type ZaloGroup = {
  groupId: string
  name: string
  avatar?: string
}

export type ZaloGroupMember = {
  uid: string
  displayName: string
  zaloName: string
}

export type SendMessageInput = {
  zaloUid: string
  threadId: string
  threadType: "user" | "group"
  text?: string
  attachments?: Array<{
    url: string
    filename: string
    fileType: "image" | "video" | "audio" | "file"
  }>
}

const BASE_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 60_000
const LOCK_RENEW_INTERVAL_MS = 10_000
// Builder deliveries fail with a network error, 429 or 5xx while it restarts.
// A restart here is short (the 2026-12-12 incident dropped ~150 deliveries in
// one second), so retry with a widening ladder instead of losing the message:
// the caller re-sends the identical body, so the builder dedupes by `sourceId`.
const WEBHOOK_RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000, 60_000]
// Deliveries that still fail are held in memory (bounded) and re-sent after
// the next successful delivery, so an outage longer than the ladder does not
// silently drop history.
const PENDING_WEBHOOK_LIMIT = 2000
// A live group message carries no thread name, and fetching it per message
// would add one Zalo round-trip to every inbound message. A group's name and
// avatar change rarely, so one lookup per account/group per 10 minutes is
// enough to create the contact with its real name.
const GROUP_METADATA_CACHE_TTL_MS = 10 * 60_000
// Manual Sync backfills at most this many messages per group. Zalo returns
// up to 50 per page and has no personal (1-1) history API, so this bounds
// both the imported history and the request burst.
const GROUP_HISTORY_MAX_MESSAGES = 200
const GROUP_HISTORY_PAGE_DELAY_MS = 400
// `getGroupInfo` takes a batch of group ids and `getGroupMembersInfo` a batch
// of member ids; Zalo rejects oversized ones.
const GROUP_INFO_CHUNK_SIZE = 20

/**
 * The gateway holds no session for this account (never started, stopped, or
 * lost when the gateway process restarted). The server maps it to 409 so
 * callers can tell "not connected yet" from a real failure.
 */
export class SessionNotConnectedError extends Error {
  constructor(zaloUid: string) {
    super(`Zalo personal session for ${zaloUid} is not connected`)
    this.name = "SessionNotConnectedError"
  }
}

/**
 * The account is connected but Zalo returned no such group (or this account is
 * not a member of it). The server maps it to 404 so callers can tell a missing
 * group from a real failure.
 */
export class GroupNotFoundError extends Error {
  constructor(zaloUid: string, groupId: string) {
    super(`Zalo group ${groupId} was not found for ${zaloUid}`)
    this.name = "GroupNotFoundError"
  }
}

export function calculateBackoffMs(
  attempt: number,
  baseMs: number = BASE_BACKOFF_MS,
  maxMs: number = MAX_BACKOFF_MS,
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt))
  const jitter = Math.floor(exponential * 0.2 * Math.random())
  return Math.min(maxMs, exponential + jitter)
}

export function signWebhookPayload(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex")
}

/**
 * A webhook status the same body can survive: the builder is restarting or
 * shedding load. Every other non-2xx means the body itself is unacceptable,
 * so a retry would only delay the messages queued behind it.
 */
function isRetryableWebhookStatus(status: number): boolean {
  return status === 429 || status >= 500
}

function sleepMs(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function withWebhookJitter(ms: number): number {
  return ms + Math.floor(ms * 0.2 * Math.random())
}

function isHttpWebhookUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

function resolveAttachmentType(
  msgType: string,
): "image" | "video" | "audio" | "file" {
  if (msgType.includes("photo") || msgType.includes("image")) {
    return "image"
  }
  if (msgType.includes("video")) {
    return "video"
  }
  if (msgType.includes("voice") || msgType.includes("audio")) {
    return "audio"
  }
  return "file"
}

export type NormalizeMessageOptions = {
  allowSelf?: boolean
  isHistorySync?: boolean
  threadName?: string
  threadAvatar?: string
  senderAvatar?: string
}

export function normalizeMessage(
  msg: Message,
  zaloUid: string,
  integrationId: string,
  options?: NormalizeMessageOptions,
): NormalizedWebhookPayload | null {
  if (msg.isSelf && !options?.allowSelf) {
    return null
  }

  const isGroup = msg.type === ThreadType.Group
  const data = msg.data
  const content = data.content

  let text = ""
  const attachments: NormalizedWebhookAttachment[] = []

  if (typeof content === "string") {
    text = content
  } else if (content && typeof content === "object") {
    if ("title" in content && typeof content.title === "string") {
      text = content.title
    }
    if ("href" in content && typeof content.href === "string" && content.href) {
      const attachmentType = resolveAttachmentType(data.msgType ?? "")
      attachments.push({
        type: attachmentType,
        url: content.href,
        name:
          "title" in content && typeof content.title === "string"
            ? content.title
            : undefined,
      })
    }
  }

  const mentions = isGroup ? (msg as GroupMessage).data.mentions : undefined
  const isMentionedMe = Array.isArray(mentions)
    ? mentions.some((m) => m.uid === zaloUid)
    : false

  return {
    zaloUid,
    integrationId,
    threadId: msg.threadId,
    threadType: isGroup ? "group" : "user",
    senderId: data.uidFrom,
    senderName: data.dName || data.uidFrom,
    messageId: data.msgId || data.cliMsgId,
    text,
    attachments,
    isMentionedMe,
    isSelf: msg.isSelf,
    timestamp: Number(data.ts) || Date.now(),
    ...(options?.isHistorySync ? { isHistorySync: true } : {}),
    ...(options?.threadName ? { threadName: options.threadName } : {}),
    ...(options?.threadAvatar ? { threadAvatar: options.threadAvatar } : {}),
    ...(options?.senderAvatar ? { senderAvatar: options.senderAvatar } : {}),
  }
}

/**
 * Normalizes one live Zalo event for the webhook. Self messages are kept: with
 * `selfListen` on, they are how a message the owner sends from their phone or
 * Zalo Web reaches InboxOS (the builder stores them as outgoing). A message
 * ChatbotX itself sent comes back this way too; the store dedupes it by
 * `sourceId` (the Zalo msgId the send recorded).
 */
export function normalizeIncomingMessage(
  msg: Message,
  zaloUid: string,
  integrationId: string,
): NormalizedWebhookPayload | null {
  return normalizeMessage(msg, zaloUid, integrationId, { allowSelf: true })
}

type ManagedSession = {
  input: StartAccountInput
  api: API | null
  lock: LockHandle | null
  renewTimer: ReturnType<typeof setInterval> | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  state: AccountConnectionState
  reconnectAttempts: number
  lastError?: string
  stopped: boolean
  initialSyncDone: boolean
  syncInProgress: boolean
  // Deliveries the builder never accepted, oldest first, drained once one
  // delivery succeeds (see `drainPendingWebhooks`).
  pendingWebhooks: NormalizedWebhookPayload[]
  drainingPending: boolean
  // Group name/avatar resolved for live group messages, keyed by group id.
  groupMetadataCache: Map<
    string,
    { name?: string; avatar?: string; fetchedAt: number }
  >
  // The login currently running for this session, so a second `/accounts/start`
  // joins it instead of stopping the session mid-connect.
  connectPromise: Promise<void> | null
}

type WebhookDelivery = {
  delivered: boolean
  attempts: number
  // True when the failure looks transient (network error, 429, 5xx), i.e. the
  // same body has a chance of being accepted later.
  retryable: boolean
  status?: number
}

export class ZaloSessionManager {
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly lockManager: RedisListenerLock
  private readonly options: {
    maxAccounts: number
    defaultProxyUrl?: string
    defaultWebhookSecret?: string
    // Test seam: the production ladder waits ~2 minutes end to end.
    webhookRetryDelaysMs?: readonly number[]
    // Test seam: the production cache entry lives 10 minutes.
    groupMetadataCacheTtlMs?: number
  }

  constructor(
    lockManager: RedisListenerLock,
    options: {
      maxAccounts: number
      defaultProxyUrl?: string
      defaultWebhookSecret?: string
      webhookRetryDelaysMs?: readonly number[]
      groupMetadataCacheTtlMs?: number
    },
  ) {
    this.lockManager = lockManager
    this.options = options
  }

  getStatus(zaloUid: string): {
    zaloUid: string
    // False when this gateway process holds no session for the account at
    // all, which is what a session-restore caller acts on. A tracked session
    // in "disconnected"/"error" is already reconnecting or needs a human.
    tracked: boolean
    state: AccountConnectionState
    reconnectAttempts: number
    lastError?: string
  } {
    const session = this.sessions.get(zaloUid)
    if (!session) {
      return {
        zaloUid,
        tracked: false,
        state: "disconnected",
        reconnectAttempts: 0,
      }
    }
    return {
      zaloUid,
      tracked: true,
      state: session.state,
      reconnectAttempts: session.reconnectAttempts,
      ...(session.lastError ? { lastError: session.lastError } : {}),
    }
  }

  getActiveCount(): number {
    return this.sessions.size
  }

  async startAccount(input: StartAccountInput): Promise<{
    zaloUid: string
    state: AccountConnectionState
  }> {
    const existing = this.sessions.get(input.zaloUid)
    if (existing && !existing.stopped) {
      if (existing.state === "connected") {
        // Update webhook config if changed
        existing.input = input
        return { zaloUid: input.zaloUid, state: existing.state }
      }
      if (existing.connectPromise) {
        // The restore cron and a user reconnect can overlap. Stopping the
        // session mid-login and starting a second one kicks the first login
        // out of Zalo (and can leave neither connected), so join the login
        // already running instead.
        await existing.connectPromise.catch(() => undefined)
        return { zaloUid: input.zaloUid, state: existing.state }
      }
    }

    if (!existing && this.sessions.size >= this.options.maxAccounts) {
      throw new Error(
        `Maximum active personal Zalo accounts (${this.options.maxAccounts}) reached`,
      )
    }

    if (existing) {
      await this.stopAccount(input.zaloUid)
    }

    const session: ManagedSession = {
      input,
      api: null,
      lock: null,
      renewTimer: null,
      reconnectTimer: null,
      state: "connecting",
      reconnectAttempts: 0,
      stopped: false,
      initialSyncDone: false,
      syncInProgress: false,
      pendingWebhooks: [],
      drainingPending: false,
      groupMetadataCache: new Map(),
      connectPromise: null,
    }
    this.sessions.set(input.zaloUid, session)

    await this.runConnect(session)
    return { zaloUid: input.zaloUid, state: session.state }
  }

  /**
   * Runs one login and exposes it on the session. `startAccount` sets the
   * session in the map before this call, so a concurrent start always sees
   * either a `connectPromise` to join or a completed session.
   */
  private async runConnect(session: ManagedSession): Promise<void> {
    const promise = this.connectSession(session)
    session.connectPromise = promise
    try {
      await promise
    } finally {
      if (session.connectPromise === promise) {
        session.connectPromise = null
      }
    }
  }

  private async connectSession(session: ManagedSession): Promise<void> {
    if (session.stopped) {
      return
    }

    const { zaloUid, credentials, proxyUrl, integrationId } = session.input

    const lock = await this.lockManager.acquire(zaloUid)
    if (!lock) {
      session.state = "error"
      session.lastError = "Another gateway instance holds the listener lock"
      logger.warn({ zaloUid }, "Failed to acquire Redis listener lock")
      return
    }
    session.lock = lock
    session.renewTimer = setInterval(async () => {
      const ok = await lock.renew()
      if (!(ok || session.stopped)) {
        logger.warn({ zaloUid }, "Lost Redis listener lock; stopping session")
        await this.stopAccount(zaloUid)
      }
    }, LOCK_RENEW_INTERVAL_MS)

    const effectiveProxy = proxyUrl ?? this.options.defaultProxyUrl
    const zalo = new Zalo({
      // Self messages are the only source of "the owner typed this on another
      // device": Zalo pushes them to every session of the account. Sends made
      // through ChatbotX echo here as well, and are deduped downstream by
      // `sourceId` (see `normalizeIncomingMessage`).
      selfListen: true,
      checkUpdate: false,
      logging: false,
      ...(effectiveProxy
        ? {
            agent: createProxyAgent(effectiveProxy),
            polyfill: createProxyFetch(effectiveProxy),
          }
        : {}),
    })

    try {
      const api = await zalo.login(credentials)
      if (session.stopped) {
        return
      }
      session.api = api
      session.state = "connected"
      session.reconnectAttempts = 0
      session.lastError = undefined

      api.listener.on("message", (msg: UserMessage | GroupMessage) => {
        this.forwardLiveMessage(session, msg).catch(() => undefined)
      })

      api.listener.on(
        "old_messages",
        (messages: Message[], threadType: ThreadType) => {
          this.handleOldMessages(session, messages, threadType).catch(
            (err: unknown) => {
              logger.warn(
                { err, zaloUid, threadType },
                "Failed to process Zalo personal old_messages batch",
              )
            },
          )
        },
      )

      api.listener.on("error", (err: unknown) => {
        logger.error({ err, zaloUid }, "Zalo listener error")
        session.lastError =
          err instanceof Error ? err.message : "Listener error"
      })

      // `listener.start()` returns while the WebSocket is still CONNECTING;
      // `requestOldMessages` sends on it without a readiness check, so the
      // initial sync must wait for the socket's own `connected` event.
      api.listener.on("connected", () => {
        if (session.stopped || session.initialSyncDone) {
          return
        }
        // Only the server-pushed `old_messages` batch runs on connect. Group
        // history backfill is manual (POST /accounts/:uid/sync) so a
        // reconnect never re-scans every group.
        this.requestOldMessages(zaloUid)
      })

      api.listener.on("closed", (code: CloseReason, reason: string) => {
        logger.warn({ zaloUid, code, reason }, "Zalo listener closed")
        if (session.stopped) {
          return
        }
        if (
          code === CloseReason.DuplicateConnection ||
          code === CloseReason.KickConnection
        ) {
          session.state = "error"
          session.lastError = `Connection kicked or duplicated (${code}): ${reason}`
          this.cleanupLockOnly(session).catch(() => undefined)
          return
        }
        session.state = "disconnected"
        this.scheduleReconnect(session)
      })

      api.listener.start({ retryOnClose: false })
      logger.info({ zaloUid, integrationId }, "Started Zalo personal listener")
    } catch (err) {
      session.state = "error"
      session.lastError =
        err instanceof Error ? err.message : "Failed to connect Zalo session"
      logger.error({ err, zaloUid }, "Failed to login Zalo personal session")
      await this.cleanupLockOnly(session)
      throw err
    }
  }

  private scheduleReconnect(session: ManagedSession): void {
    if (session.stopped || session.reconnectTimer) {
      return
    }
    const delayMs = calculateBackoffMs(session.reconnectAttempts)
    session.reconnectAttempts += 1
    logger.info(
      {
        zaloUid: session.input.zaloUid,
        attempt: session.reconnectAttempts,
        delayMs,
      },
      "Scheduling Zalo personal reconnect",
    )
    session.reconnectTimer = setTimeout(async () => {
      session.reconnectTimer = null
      if (session.stopped) {
        return
      }
      await this.cleanupLockOnly(session)
      try {
        await this.runConnect(session)
      } catch {
        this.scheduleReconnect(session)
      }
    }, delayMs)
  }

  private async cleanupLockOnly(session: ManagedSession): Promise<void> {
    if (session.renewTimer) {
      clearInterval(session.renewTimer)
      session.renewTimer = null
    }
    if (session.lock) {
      await session.lock.release()
      session.lock = null
    }
  }

  syncHistory(zaloUid: string): Promise<{ ok: boolean }> {
    const session = this.sessions.get(zaloUid)
    if (
      !session ||
      session.stopped ||
      !session.api ||
      session.state !== "connected"
    ) {
      return Promise.reject(new SessionNotConnectedError(zaloUid))
    }
    if (session.syncInProgress) {
      return Promise.resolve({ ok: true })
    }
    session.syncInProgress = true
    // Backfill runs in the background: the HTTP caller must not wait for
    // dozens of paginated Zalo requests. Dedupe by `sourceId` keeps it
    // idempotent, so re-running Sync is safe.
    this.backfillGroupHistory(session)
      .catch((err: unknown) => {
        logger.warn({ err, zaloUid }, "Group history backfill failed")
      })
      .finally(() => {
        session.syncInProgress = false
      })
    return Promise.resolve({ ok: true })
  }

  /**
   * The account's whole friend list, so the builder can add every friend as a
   * contact even when the two never chatted (1-1 history has no API).
   */
  async listFriends(zaloUid: string): Promise<ZaloFriend[]> {
    const session = this.sessions.get(zaloUid)
    if (!session?.api || session.stopped || session.state !== "connected") {
      throw new SessionNotConnectedError(zaloUid)
    }
    const friends = await session.api.getAllFriends()
    return friends
      .filter((f) => Boolean(f.userId))
      .map((f) => ({
        userId: f.userId,
        displayName: f.displayName || f.zaloName || f.userId,
        ...(f.avatar ? { avatar: f.avatar } : {}),
        ...(f.phoneNumber ? { phoneNumber: f.phoneNumber } : {}),
      }))
  }

  /**
   * Every group the account belongs to, with the name and avatar Zalo holds
   * for it, so the builder can add each group as a contact/conversation. The
   * group list is the only complete source: Zalo returns no message history
   * for many groups, and a conversation is otherwise only created once a
   * message arrives.
   */
  async listGroups(zaloUid: string): Promise<ZaloGroup[]> {
    const session = this.sessions.get(zaloUid)
    if (!session?.api || session.stopped || session.state !== "connected") {
      throw new SessionNotConnectedError(zaloUid)
    }
    const api = session.api
    const groups = await api.getAllGroups()
    const groupIds = Object.keys(groups.gridVerMap ?? {})
    const metadata = await this.loadGroupMetadata(api, groupIds, zaloUid)

    return groupIds.map((groupId) => {
      const meta = metadata.get(groupId)
      // Same fallback the inbound webhook uses when it has no thread name.
      const name = meta?.name?.trim() || `Group ${groupId}`
      return {
        groupId,
        name,
        ...(meta?.avatar ? { avatar: meta.avatar } : {}),
      }
    })
  }

  private async loadGroupMetadata(
    api: API,
    groupIds: string[],
    zaloUid: string,
  ): Promise<Map<string, { name?: string; avatar?: string }>> {
    const metadata = new Map<string, { name?: string; avatar?: string }>()
    for (let i = 0; i < groupIds.length; i += GROUP_INFO_CHUNK_SIZE) {
      const chunk = groupIds.slice(i, i + GROUP_INFO_CHUNK_SIZE)
      try {
        const res = await api.getGroupInfo(chunk)
        for (const [id, info] of Object.entries(res.gridInfoMap ?? {})) {
          metadata.set(id, { name: info.name, avatar: info.avt })
        }
      } catch (err) {
        // A failed chunk degrades to the `Group <id>` fallback instead of
        // failing the whole listing: an unnamed conversation still lets the
        // user reach the group and send into it.
        logger.warn(
          { err, zaloUid, count: chunk.length },
          "Failed to load Zalo group metadata",
        )
      }
    }
    return metadata
  }

  /**
   * Every member of one group with the names Zalo holds for them, so a caller
   * can match names coming from an external source (a Sheet, CB-6). The group
   * info is the only listing that carries the member ids; a second, batched
   * call resolves the profiles. A failed batch fails the whole request rather
   * than returning a quietly truncated list, because a partial list reads as
   * "these members do not exist" to whoever matches names against it.
   *
   * Zalo may truncate `memberIds` for very large groups and
   * `getGroupMembersInfo` takes no cursor, so there is no way to page past it.
   * Every id the group info carries is unioned in (`memberIds`, the versioned
   * `memVerList` entries and the inline profiles), which can widen a truncated
   * one but cannot recover a missing tail either.
   */
  async listGroupMembers(
    zaloUid: string,
    groupId: string,
  ): Promise<ZaloGroupMember[]> {
    const session = this.sessions.get(zaloUid)
    if (!session?.api || session.stopped || session.state !== "connected") {
      throw new SessionNotConnectedError(zaloUid)
    }
    const api = session.api
    const info = await api.getGroupInfo([groupId])
    const group = info.gridInfoMap?.[groupId]
    if (!group) {
      throw new GroupNotFoundError(zaloUid, groupId)
    }

    // Union every id source the group info carries. `memVerList` entries are
    // `<uid>_<version>` (the same versioned shape zca-js sends), and inline
    // profiles cost nothing; each source can only widen a truncated roster.
    const memberIds = [
      ...(group.memberIds ?? []),
      ...(group.memVerList ?? []).map((entry) => entry.split("_")[0] ?? entry),
      ...(group.currentMems ?? []).map((m) => m.id),
    ]
    const uniqueIds = Array.from(new Set(memberIds.filter(Boolean)))
    const inlineProfiles = new Map(
      (group.currentMems ?? []).map((m) => [m.id, m]),
    )

    const members: ZaloGroupMember[] = []
    for (let i = 0; i < uniqueIds.length; i += GROUP_INFO_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + GROUP_INFO_CHUNK_SIZE)
      const res = await api.getGroupMembersInfo(chunk)
      // zca-js sends each id as `<uid>_0`, so Zalo may key the profile map by
      // that versioned id. Normalize both shapes; a wrong guess here would
      // silently turn every name into a bare uid.
      const profilesByUid = new Map(
        Object.entries(res.profiles ?? {}).map(([key, profile]) => [
          key.endsWith("_0") ? key.slice(0, -2) : key,
          profile,
        ]),
      )
      for (const uid of chunk) {
        const profile = profilesByUid.get(uid)
        // Zalo sometimes omits a profile even though the group info already
        // carried the member's names, so prefer those over dropping to the uid
        // (which would read as a different person to whoever matches names).
        const inline = inlineProfiles.get(uid)
        const displayName =
          profile?.displayName?.trim() ||
          profile?.zaloName?.trim() ||
          inline?.dName?.trim() ||
          inline?.zaloName?.trim() ||
          uid
        members.push({
          uid,
          displayName,
          zaloName:
            profile?.zaloName?.trim() ||
            inline?.zaloName?.trim() ||
            displayName,
        })
      }
    }
    return members
  }

  private requestOldMessages(zaloUid: string): void {
    const session = this.sessions.get(zaloUid)
    if (
      !session ||
      session.stopped ||
      !session.api ||
      session.state !== "connected"
    ) {
      return
    }
    // `requestOldMessages` calls `ws.send()` directly, so it throws
    // synchronously when the socket is not yet OPEN.
    try {
      session.api.listener.requestOldMessages(ThreadType.User)
      session.api.listener.requestOldMessages(ThreadType.Group)
    } catch (err) {
      logger.warn({ err, zaloUid }, "Initial Zalo personal history sync failed")
    }
    session.initialSyncDone = true
  }

  private async backfillGroupHistory(session: ManagedSession): Promise<void> {
    const api = session.api
    if (!api) {
      return
    }
    const { zaloUid, integrationId } = session.input

    let groupIds: string[] = []
    try {
      const groups = await api.getAllGroups()
      groupIds = Object.keys(groups.gridVerMap ?? {})
    } catch (err) {
      logger.warn({ err, zaloUid }, "Failed to list Zalo groups for backfill")
      return
    }

    // One group at a time, one message at a time: the backfill can span
    // thousands of messages and the builder creates contacts from them, so a
    // parallel burst would only race the same proxy the retry ladder is
    // trying to wait out.
    let total = 0
    for (const groupId of groupIds) {
      if (session.stopped) {
        break
      }
      try {
        total += await this.backfillOneGroup({
          api,
          session,
          groupId,
          zaloUid,
          integrationId,
        })
      } catch (err) {
        logger.warn(
          { err, zaloUid, groupId },
          "Zalo group history backfill failed for group",
        )
      }
    }

    logger.info(
      { zaloUid, groups: groupIds.length, messages: total },
      "Zalo group history backfill finished",
    )
  }

  private async backfillOneGroup(input: {
    api: API
    session: ManagedSession
    groupId: string
    zaloUid: string
    integrationId: string
  }): Promise<number> {
    const { api, session, groupId, zaloUid, integrationId } = input

    let threadName: string | undefined
    let threadAvatar: string | undefined
    try {
      const info = await api.getGroupInfo([groupId])
      const meta = info.gridInfoMap?.[groupId]
      threadName = meta?.name
      threadAvatar = meta?.avt
    } catch (err) {
      logger.warn(
        { err, zaloUid, groupId },
        "Failed to load Zalo group metadata",
      )
    }

    let fetched = 0
    let lastMsgId: string | undefined
    let isOld: number | undefined
    let pages = 0
    let stopReason = "cap"

    while (fetched < GROUP_HISTORY_MAX_MESSAGES) {
      if (session.stopped) {
        stopReason = "stopped"
        break
      }
      const page = await api.getCloudMessage(
        groupId,
        lastMsgId,
        lastMsgId === undefined ? undefined : { isOld },
      )
      pages += 1

      if (page.error && page.error !== 0) {
        stopReason = `error:${page.error}`
        break
      }
      const messages = page.groupMsgs ?? []
      if (messages.length === 0) {
        stopReason = page.isFiltered === 1 ? "filtered" : "empty"
        break
      }

      for (const msg of messages) {
        if (fetched >= GROUP_HISTORY_MAX_MESSAGES) {
          break
        }
        const normalized = normalizeMessage(msg, zaloUid, integrationId, {
          allowSelf: true,
          isHistorySync: true,
          ...(threadName ? { threadName } : {}),
          ...(threadAvatar ? { threadAvatar } : {}),
        })
        if (normalized) {
          await this.deliverWebhook(session, normalized)
        }
        fetched += 1
      }

      if (fetched >= GROUP_HISTORY_MAX_MESSAGES) {
        stopReason = "cap"
        break
      }
      if (page.hasMore !== 1) {
        stopReason = "no-more"
        break
      }
      if (!page.lastMsgId || page.lastMsgId === lastMsgId) {
        stopReason = "cursor-stuck"
        break
      }
      lastMsgId = page.lastMsgId
      isOld = page.isOld
      const { promise: delay, resolve: resume } = Promise.withResolvers<void>()
      setTimeout(resume, GROUP_HISTORY_PAGE_DELAY_MS)
      await delay
    }

    logger.info(
      { zaloUid, groupId, messages: fetched, pages, stopReason },
      "Zalo group history backfilled",
    )
    return fetched
  }

  private async enrichThreadMetadata(
    api: API,
    messages: Message[],
    threadType: ThreadType,
  ): Promise<Map<string, { name?: string; avatar?: string }>> {
    const metadata = new Map<string, { name?: string; avatar?: string }>()
    const uniqueIds = Array.from(
      new Set(messages.map((m) => m.threadId).filter(Boolean)),
    )

    for (let i = 0; i < uniqueIds.length; i += GROUP_INFO_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + GROUP_INFO_CHUNK_SIZE)
      try {
        if (threadType === ThreadType.Group) {
          const res = await api.getGroupInfo(chunk)
          for (const [id, info] of Object.entries(res.gridInfoMap ?? {})) {
            metadata.set(id, { name: info.name, avatar: info.avt })
          }
        } else {
          const res = await api.getUserInfo(chunk)
          for (const [id, info] of Object.entries(res.changed_profiles ?? {})) {
            metadata.set(id, {
              name: info.displayName || info.zaloName,
              avatar: info.avatar,
            })
          }
        }
      } catch (err) {
        logger.warn(
          { err, threadType, count: chunk.length },
          "Failed to enrich Zalo thread metadata",
        )
      }
      if (i + GROUP_INFO_CHUNK_SIZE < uniqueIds.length) {
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    }

    return metadata
  }

  private async handleOldMessages(
    session: ManagedSession,
    messages: Message[],
    threadType: ThreadType,
  ): Promise<void> {
    if (session.stopped || !session.api || messages.length === 0) {
      return
    }
    const { zaloUid, integrationId } = session.input
    const metadata = await this.enrichThreadMetadata(
      session.api,
      messages,
      threadType,
    )

    // Sequential on purpose: this batch can be a whole group's history and
    // every delivery may sit through the retry ladder, so the batch must not
    // fan out into a burst the recovering builder has to absorb.
    let undelivered = 0
    for (const msg of messages) {
      if (session.stopped) {
        break
      }
      const meta = metadata.get(msg.threadId)
      const normalized = normalizeMessage(msg, zaloUid, integrationId, {
        allowSelf: true,
        isHistorySync: true,
        threadName: meta?.name,
        threadAvatar: meta?.avatar,
      })
      if (!normalized) {
        continue
      }
      const delivered = await this.deliverWebhook(session, normalized)
      if (!delivered) {
        undelivered += 1
      }
    }

    if (undelivered > 0) {
      // Zalo pushes a history batch once and `initialSyncDone` would otherwise
      // stop the next `connected` event from asking again, so the messages the
      // builder never accepted would never be re-fetched. Clearing it makes
      // the next connect request history for the whole account again; the
      // builder dedupes whatever it already stored by `sourceId`.
      session.initialSyncDone = false
      logger.warn(
        {
          zaloUid,
          undelivered,
          messages: messages.length,
          queued: session.pendingWebhooks.length,
        },
        "Zalo personal history sync left messages undelivered; history will be requested again on next connect",
      )
    }
  }

  async stopAccount(zaloUid: string): Promise<void> {
    const session = this.sessions.get(zaloUid)
    if (!session) {
      return
    }
    session.stopped = true
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer)
      session.reconnectTimer = null
    }
    if (session.api) {
      try {
        session.api.listener.stop()
      } catch (err) {
        logger.warn({ err, zaloUid }, "Error stopping Zalo listener")
      }
      session.api = null
    }
    await this.cleanupLockOnly(session)
    session.state = "disconnected"
    if (session.pendingWebhooks.length > 0) {
      // The queue belongs to the builder session that is going away: keeping
      // it would replay old messages under a new integration on the next
      // start.
      logger.warn(
        { zaloUid, pending: session.pendingWebhooks.length },
        "Dropping pending Zalo personal webhooks on stop",
      )
      session.pendingWebhooks = []
    }
    this.sessions.delete(zaloUid)
    logger.info({ zaloUid }, "Stopped Zalo personal listener")
  }

  async stopAll(): Promise<void> {
    const uids = [...this.sessions.keys()]
    await Promise.all(uids.map((uid) => this.stopAccount(uid)))
  }

  async verifyCredentials(
    credentials: AccountCredentials,
    proxyUrl?: string,
  ): Promise<{ zaloUid: string; displayName: string; avatar?: string }> {
    const effectiveProxy = proxyUrl ?? this.options.defaultProxyUrl
    const zalo = new Zalo({
      selfListen: false,
      checkUpdate: false,
      logging: false,
      ...(effectiveProxy
        ? {
            agent: createProxyAgent(effectiveProxy),
            polyfill: createProxyFetch(effectiveProxy),
          }
        : {}),
    })
    const api = await zalo.login(credentials)
    const zaloUid = api.getOwnId()
    let displayName = zaloUid
    let avatar: string | undefined
    try {
      const info = await api.fetchAccountInfo()
      const profile = (
        info as {
          profile?: { displayName?: string; zaloName?: string; avatar?: string }
        }
      )?.profile
      displayName = profile?.displayName ?? profile?.zaloName ?? zaloUid
      avatar = profile?.avatar
    } catch (err) {
      logger.warn({ err, zaloUid }, "fetchAccountInfo failed during verify")
    }
    return { zaloUid, displayName, avatar }
  }

  async sendMessage(
    input: SendMessageInput,
  ): Promise<{ messageIds: string[] }> {
    const session = this.sessions.get(input.zaloUid)
    if (!session?.api || session.state !== "connected") {
      throw new SessionNotConnectedError(input.zaloUid)
    }

    const threadType =
      input.threadType === "group" ? ThreadType.Group : ThreadType.User

    const attachments = await Promise.all(
      (input.attachments ?? []).map(async (att) => {
        const res = await fetch(att.url)
        if (!res.ok) {
          throw new Error(
            `Failed to download attachment (${res.status}) for Zalo send`,
          )
        }
        const buffer = Buffer.from(await res.arrayBuffer())
        const filename = (
          att.filename.includes(".") ? att.filename : `${att.filename}.bin`
        ) as `${string}.${string}`
        return {
          data: buffer,
          filename,
          metadata: { totalSize: buffer.byteLength },
        }
      }),
    )

    const result = await session.api.sendMessage(
      {
        msg: input.text ?? "",
        ...(attachments.length > 0 ? { attachments } : {}),
      },
      input.threadId,
      threadType,
    )

    const messageIds: string[] = []
    if (result.message?.msgId !== undefined) {
      messageIds.push(String(result.message.msgId))
    }
    for (const att of result.attachment ?? []) {
      if (att.msgId !== undefined) {
        messageIds.push(String(att.msgId))
      }
    }
    return { messageIds }
  }

  /**
   * Forwards one live Zalo event. A self message (the owner typing on their
   * phone or Zalo Web) is the only record of that send, so it travels the same
   * path as any other event. It carries the owner's own display name and no
   * thread name, though, so the peer's profile is resolved first — otherwise a
   * brand-new 1-1 conversation would be named after the owner. A live group
   * message carries no thread name either, so the group's name and avatar are
   * resolved from Zalo before sending; otherwise the builder would create the
   * contact as `Group <id>` until someone runs Sync. Every failure here
   * degrades to the payload as received.
   */
  private async forwardLiveMessage(
    session: ManagedSession,
    msg: UserMessage | GroupMessage,
  ): Promise<void> {
    if (session.stopped) {
      return
    }
    const { zaloUid, integrationId } = session.input
    const normalized = normalizeIncomingMessage(msg, zaloUid, integrationId)
    if (!normalized) {
      return
    }

    let payload = normalized
    if (
      session.api &&
      normalized.threadType === "group" &&
      !normalized.threadName
    ) {
      const meta = await this.resolveGroupMetadata(session, normalized.threadId)
      if (meta) {
        payload = {
          ...normalized,
          ...(meta.name ? { threadName: meta.name } : {}),
          ...(meta.avatar ? { threadAvatar: meta.avatar } : {}),
        }
      }
    } else if (
      normalized.isSelf &&
      normalized.threadType === "user" &&
      session.api
    ) {
      const metadata = await this.enrichThreadMetadata(
        session.api,
        [msg],
        ThreadType.User,
      )
      const meta = metadata.get(normalized.threadId)
      if (meta) {
        payload = {
          ...normalized,
          ...(meta.name ? { threadName: meta.name } : {}),
          ...(meta.avatar ? { threadAvatar: meta.avatar } : {}),
        }
      }
    }

    await this.deliverWebhook(session, payload)
  }

  /**
   * Name and avatar Zalo holds for one group, cached per account for
   * `GROUP_METADATA_CACHE_TTL_MS`. A failed lookup is not cached, so the next
   * message retries it; the caller falls back to the payload as received.
   */
  private async resolveGroupMetadata(
    session: ManagedSession,
    groupId: string,
  ): Promise<{ name?: string; avatar?: string } | null> {
    const cached = session.groupMetadataCache.get(groupId)
    const ttlMs =
      this.options.groupMetadataCacheTtlMs ?? GROUP_METADATA_CACHE_TTL_MS
    if (cached && Date.now() - cached.fetchedAt < ttlMs) {
      return cached
    }
    const api = session.api
    if (!api) {
      return cached ?? null
    }
    try {
      const res = await api.getGroupInfo([groupId])
      const info = res.gridInfoMap?.[groupId]
      if (!info) {
        return cached ?? null
      }
      const entry = { name: info.name, avatar: info.avt, fetchedAt: Date.now() }
      session.groupMetadataCache.set(groupId, entry)
      return entry
    } catch (err) {
      logger.warn(
        { err, zaloUid: session.input.zaloUid, groupId },
        "Failed to resolve Zalo group metadata for live message",
      )
      return cached ?? null
    }
  }

  /**
   * Sends one payload and, when the builder never accepted it, keeps it for a
   * later drain. A permanent rejection (4xx other than 429) is dropped: the
   * builder would reject the same body again.
   */
  private async deliverWebhook(
    session: ManagedSession,
    payload: NormalizedWebhookPayload,
  ): Promise<boolean> {
    const { webhookUrl, webhookSecret } = session.input
    const delivery = await this.forwardWebhook(
      webhookUrl,
      webhookSecret ?? this.options.defaultWebhookSecret,
      payload,
      // A non-empty queue means the builder is known to be failing. Burning a
      // full ladder on every history message would hold the batch for hours
      // (150 messages x ~2 minutes) while live messages wait behind the same
      // session, so try once and let the queue own the retrying.
      session.pendingWebhooks.length > 0 ? 1 : undefined,
    )
    if (delivery.delivered) {
      await this.drainPendingWebhooks(session)
      return true
    }
    if (delivery.retryable) {
      this.enqueuePendingWebhook(session, payload)
    }
    return false
  }

  private enqueuePendingWebhook(
    session: ManagedSession,
    payload: NormalizedWebhookPayload,
  ): void {
    session.pendingWebhooks.push(payload)
    const overflow = session.pendingWebhooks.length - PENDING_WEBHOOK_LIMIT
    if (overflow > 0) {
      session.pendingWebhooks.splice(0, overflow)
      logger.warn(
        {
          zaloUid: payload.zaloUid,
          cap: PENDING_WEBHOOK_LIMIT,
          dropped: overflow,
          pending: session.pendingWebhooks.length,
        },
        "Pending Zalo personal webhook queue is full; dropped oldest deliveries",
      )
    }
  }

  /**
   * Re-sends everything the builder missed, oldest first, so the conversation
   * is still created from the message that started it. Concurrent drains
   * collapse through `drainingPending` to keep that order. A transient failure
   * stops the drain and keeps the rest for the next success; a permanent
   * rejection drops that one payload so it cannot block the queue forever.
   */
  private async drainPendingWebhooks(session: ManagedSession): Promise<void> {
    if (session.drainingPending || session.pendingWebhooks.length === 0) {
      return
    }
    session.drainingPending = true
    let drained = 0
    try {
      while (!session.stopped && session.pendingWebhooks.length > 0) {
        const next = session.pendingWebhooks[0]
        if (!next) {
          break
        }
        const { webhookUrl, webhookSecret } = session.input
        const delivery = await this.forwardWebhook(
          webhookUrl,
          webhookSecret ?? this.options.defaultWebhookSecret,
          next,
        )
        if (!delivery.delivered && delivery.retryable) {
          break
        }
        session.pendingWebhooks.shift()
        if (delivery.delivered) {
          drained += 1
        } else {
          // A permanent rejection: drop it rather than let it block the queue,
          // and say which message went so the loss is traceable.
          logger.warn(
            {
              zaloUid: session.input.zaloUid,
              messageId: next.messageId,
              status: delivery.status,
            },
            "Dropping a queued Zalo personal webhook the builder rejected",
          )
        }
      }
    } finally {
      session.drainingPending = false
    }
    if (drained > 0) {
      logger.info(
        {
          zaloUid: session.input.zaloUid,
          drained,
          pending: session.pendingWebhooks.length,
        },
        "Drained pending Zalo personal webhooks to builder",
      )
    }
    // A lost history batch cleared `initialSyncDone`, but resetting the flag
    // alone only helps on the next `connected` event — and the session often
    // stays connected (it was the builder that was down). Now that the builder
    // answers again, ask Zalo for the history right away instead of waiting
    // for a reconnect that may never come.
    const shouldReRequestHistory =
      drained > 0 &&
      session.pendingWebhooks.length === 0 &&
      !session.initialSyncDone &&
      session.state === "connected"
    if (shouldReRequestHistory) {
      logger.info(
        { zaloUid: session.input.zaloUid },
        "Re-requesting Zalo personal history after a successful drain",
      )
      this.requestOldMessages(session.input.zaloUid)
    }
  }

  /**
   * Delivers one payload to the builder, retrying transient failures (network
   * error, 429, 5xx) with a widening ladder. The body is built once, so every
   * attempt carries the identical `messageId` for the builder to dedupe by
   * `sourceId`. Any other 4xx is permanent: retrying it would only delay the
   * messages behind it.
   */
  private async forwardWebhook(
    webhookUrl: string,
    secret: string | undefined,
    payload: NormalizedWebhookPayload,
    maxAttemptsOverride?: number,
  ): Promise<WebhookDelivery> {
    const body = JSON.stringify(payload)
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    }
    if (secret) {
      headers["X-Zalo-Personal-Signature"] = signWebhookPayload(body, secret)
    }

    // The URL comes from the builder, but the gateway is the process making the
    // request: accept only the two schemes a webhook can use, so a mis-set URL
    // cannot reach a file or a socket.
    if (!isHttpWebhookUrl(webhookUrl)) {
      logger.error(
        { zaloUid: payload.zaloUid, messageId: payload.messageId },
        "Refusing to deliver to a webhook URL that is not http(s)",
      )
      return { delivered: false, attempts: 0, retryable: false }
    }

    const delays = this.options.webhookRetryDelaysMs ?? WEBHOOK_RETRY_DELAYS_MS
    // The ladder itself ends the loop once its delays run out, so an override
    // only ever shortens the attempts.
    const maxAttempts = maxAttemptsOverride ?? delays.length + 1
    let attempts = 0
    let lastStatus: number | undefined

    while (attempts < maxAttempts) {
      attempts += 1
      let retryable = true
      try {
        // The destination is the operator-configured builder webhook, checked
        // by `isHttpWebhookUrl` above; the gateway has no other way to reach
        // the builder.
        // pi-lens-ignore: ts-ssrf -- fixed operator-configured builder endpoint
        const response = await fetch(webhookUrl, {
          method: "POST",
          headers,
          body,
        })
        if (response.ok) {
          return { delivered: true, attempts, retryable: false }
        }
        lastStatus = response.status
        retryable = isRetryableWebhookStatus(response.status)
        if (!retryable) {
          logger.warn(
            {
              status: response.status,
              attempts,
              zaloUid: payload.zaloUid,
              messageId: payload.messageId,
            },
            "Builder webhook rejected the delivery; not retrying",
          )
          return {
            delivered: false,
            attempts,
            retryable: false,
            status: response.status,
          }
        }
      } catch (err) {
        logger.warn(
          {
            err,
            attempts,
            zaloUid: payload.zaloUid,
            messageId: payload.messageId,
          },
          "Builder webhook delivery failed; retrying",
        )
      }

      const retryDelayMs = delays[attempts - 1]
      if (retryDelayMs === undefined) {
        break
      }
      await sleepMs(withWebhookJitter(retryDelayMs))
    }

    logger.error(
      {
        ...(lastStatus === undefined ? {} : { status: lastStatus }),
        attempts,
        zaloUid: payload.zaloUid,
        threadId: payload.threadId,
        messageId: payload.messageId,
      },
      "Gave up delivering Zalo personal webhook to builder",
    )
    return {
      delivered: false,
      attempts,
      retryable: true,
      ...(lastStatus === undefined ? {} : { status: lastStatus }),
    }
  }
}
