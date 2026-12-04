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
  // The login currently running for this session, so a second `/accounts/start`
  // joins it instead of stopping the session mid-connect.
  connectPromise: Promise<void> | null
}

export class ZaloSessionManager {
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly lockManager: RedisListenerLock
  private readonly options: {
    maxAccounts: number
    defaultProxyUrl?: string
    defaultWebhookSecret?: string
  }

  constructor(
    lockManager: RedisListenerLock,
    options: {
      maxAccounts: number
      defaultProxyUrl?: string
      defaultWebhookSecret?: string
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
    const { zaloUid, integrationId, webhookUrl, webhookSecret } = session.input
    const secret = webhookSecret ?? this.options.defaultWebhookSecret

    let groupIds: string[] = []
    try {
      const groups = await api.getAllGroups()
      groupIds = Object.keys(groups.gridVerMap ?? {})
    } catch (err) {
      logger.warn({ err, zaloUid }, "Failed to list Zalo groups for backfill")
      return
    }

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
          webhookUrl,
          secret,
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
    webhookUrl: string
    secret?: string
  }): Promise<number> {
    const {
      api,
      session,
      groupId,
      zaloUid,
      integrationId,
      webhookUrl,
      secret,
    } = input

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
          await this.forwardWebhook(webhookUrl, secret, normalized)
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
    const { zaloUid, integrationId, webhookUrl, webhookSecret } = session.input
    const secret = webhookSecret ?? this.options.defaultWebhookSecret
    const metadata = await this.enrichThreadMetadata(
      session.api,
      messages,
      threadType,
    )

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
      await this.forwardWebhook(webhookUrl, secret, normalized).catch(
        (err: unknown) => {
          logger.warn(
            { err, zaloUid, messageId: normalized.messageId },
            "Failed to forward history message",
          )
        },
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
   * brand-new 1-1 conversation would be named after the owner. Every failure
   * here degrades to the payload as received.
   */
  private async forwardLiveMessage(
    session: ManagedSession,
    msg: UserMessage | GroupMessage,
  ): Promise<void> {
    if (session.stopped) {
      return
    }
    const { zaloUid, integrationId, webhookUrl, webhookSecret } = session.input
    const normalized = normalizeIncomingMessage(msg, zaloUid, integrationId)
    if (!normalized) {
      return
    }

    let payload = normalized
    if (normalized.isSelf && normalized.threadType === "user" && session.api) {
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

    await this.forwardWebhook(
      webhookUrl,
      webhookSecret ?? this.options.defaultWebhookSecret,
      payload,
    )
  }

  private async forwardWebhook(
    webhookUrl: string,
    secret: string | undefined,
    payload: NormalizedWebhookPayload,
  ): Promise<void> {
    const body = JSON.stringify(payload)
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    }
    if (secret) {
      headers["X-Zalo-Personal-Signature"] = signWebhookPayload(body, secret)
    }

    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers,
        body,
      })
      if (!response.ok) {
        logger.warn(
          {
            status: response.status,
            zaloUid: payload.zaloUid,
            threadId: payload.threadId,
          },
          "Builder webhook returned non-OK status",
        )
      }
    } catch (err) {
      logger.error(
        { err, zaloUid: payload.zaloUid, threadId: payload.threadId },
        "Failed to forward Zalo personal webhook to builder",
      )
    }
  }
}
