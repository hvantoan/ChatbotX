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
  mentions?: ZaloMessageMention[]
}

export type ZaloMessageMention = {
  uid: string
  pos: number
  len: number
  type?: number
}

/**
 * Hình dạng tối thiểu của một `group_event` zca-js. Kiểu tường minh để test
 * bắn được sự kiện giả mà không phải dựng cả `GroupEvent` của zca-js.
 */
export type GroupEventLike = {
  type: string
  threadId: string
  isSelf: boolean
  act?: string
  data: unknown
}

export type ZaloGroupEventType =
  | "join"
  | "leave"
  | "remove_member"
  | "block_member"
  | "add_admin"
  | "remove_admin"
  | "update"
  | "update_avatar"
  | "join_request"
  | "reconnect"
  | "other"

export type NormalizedGroupEventMember = {
  uid: string
  displayName?: string
  avatar?: string
}

/**
 * Sự kiện nhóm gửi sang builder trên cùng webhook đã ký với tin nhắn.
 * `reconnect` là tín hiệu tổng hợp khi phiên kết nối lại (có thể đã bỏ lỡ sự
 * kiện trong lúc mất kết nối), không phải sự kiện của zca-js.
 */
export type NormalizedGroupEventPayload = {
  eventType: "group_event"
  zaloUid: string
  integrationId: string
  type: ZaloGroupEventType
  groupId?: string
  groupName?: string
  avatar?: string
  creatorId?: string
  updateMembers: NormalizedGroupEventMember[]
  /** Milisecond theo Zalo; thiếu thì dùng thời điểm nhận tại gateway. */
  time: number
  sourceId?: string
  version?: string
}

export type WebhookPayload =
  | NormalizedWebhookPayload
  | NormalizedGroupEventPayload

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

export type ZaloGroupMemberRole = "owner" | "admin" | "member"

export type ZaloGroupMember = {
  uid: string
  displayName: string
  zaloName: string
  avatar?: string
  role: ZaloGroupMemberRole
}

export type ZaloGroupSnapshot = {
  group: {
    groupId: string
    name: string
    avatar?: string
    totalMember: number
    returnedCount: number
    isTruncated: boolean
    creatorId?: string
    adminIds: string[]
  }
  members: ZaloGroupMember[]
}

export type ZaloGroupSnapshotOptions = {
  refresh?: boolean
  priority?: "interactive" | "background"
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

export type SendTypingInput = {
  zaloUid: string
  threadId: string
  threadType: "user" | "group"
}

const BASE_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 60_000
const LOCK_RENEW_INTERVAL_MS = 10_000
/**
 * Thang chờ khi builder đang khởi động lại (sự cố 2026-12-12 làm mất ~150 tin
 * lịch sử trong một giây): gửi lại y nguyên body để builder khử trùng theo
 * `sourceId`.
 */
const WEBHOOK_RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000, 60_000]
/** Giới hạn hàng đợi trong bộ nhớ của mỗi tài khoản; quá ngưỡng thì bỏ tin cũ nhất. */
const PENDING_WEBHOOK_LIMIT = 2000
/** Nhóm Zalo đổi tên và hình rất ít, nên mỗi tài khoản chỉ tra lại sau 10 phút. */
const GROUP_METADATA_CACHE_TTL_MS = 10 * 60_000
// Manual Sync backfills at most this many messages per group. Zalo returns
// up to 50 per page and has no personal (1-1) history API, so this bounds
// both the imported history and the request burst.
const GROUP_HISTORY_MAX_MESSAGES = 200
const GROUP_HISTORY_PAGE_DELAY_MS = 400
// `getGroupInfo` takes a batch of group ids and `getGroupMembersInfo` a batch
// of member ids; Zalo rejects oversized ones.
const GROUP_INFO_CHUNK_SIZE = 20
const MEMBER_CALL_WINDOW_MS = 60_000
const MEMBER_REFRESH_COOLDOWN_MS = 60_000
const MEMBER_BACKOFF_BASE_MS = 5000
const MEMBER_BACKOFF_MAX_MS = 60_000
const MEMBER_DEFAULT_CALLS_PER_MINUTE = 60

type MemberPriority = "interactive" | "background"
const MEMBER_PRIORITY_RANK: Record<MemberPriority, number> = {
  interactive: 0,
  background: 1,
}

type MemberQueueTask = {
  priority: MemberPriority
  seq: number
  run: () => Promise<void>
  reject: (error: unknown) => void
}

function isThrottleOrServerError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false
  }
  const candidate = error as {
    status?: unknown
    statusCode?: unknown
    code?: unknown
    message?: unknown
  }
  const status = Number(
    candidate.status ?? candidate.statusCode ?? candidate.code,
  )
  if (status === 429 || (status >= 500 && status <= 599)) {
    return true
  }
  const message = String(candidate.message ?? "").toLowerCase()
  return (
    message.includes("429") ||
    message.includes("rate limit") ||
    message.includes("too many") ||
    message.includes("temporarily unavailable")
  )
}

function isRateLimitError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false
  }
  const candidate = error as {
    status?: unknown
    statusCode?: unknown
    code?: unknown
    message?: unknown
  }
  const status = Number(
    candidate.status ?? candidate.statusCode ?? candidate.code,
  )
  return (
    status === 429 ||
    String(candidate.message ?? "")
      .toLowerCase()
      .includes("429")
  )
}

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

export class RefreshCooldownError extends Error {
  readonly retryAfterSeconds: number
  readonly refreshCooldownUntil: Date

  constructor(retryAfterSeconds: number, refreshCooldownUntil: Date) {
    super(
      `Zalo group refresh is on cooldown for ${retryAfterSeconds} more seconds`,
    )
    this.name = "RefreshCooldownError"
    this.retryAfterSeconds = retryAfterSeconds
    this.refreshCooldownUntil = refreshCooldownUntil
  }
}

export class MemberRateLimitedError extends Error {
  readonly retryAfterSeconds: number

  constructor(retryAfterSeconds: number) {
    super(
      `Zalo member snapshot is rate limited; retry in ${retryAfterSeconds}s`,
    )
    this.name = "MemberRateLimitedError"
    this.retryAfterSeconds = retryAfterSeconds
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

  const rawMentions = isGroup ? (msg as GroupMessage).data.mentions : undefined
  const mentions: ZaloMessageMention[] = []
  if (Array.isArray(rawMentions)) {
    for (const mention of rawMentions) {
      if (!mention || typeof mention.uid !== "string") {
        continue
      }
      const pos = Number(mention.pos)
      if (!Number.isSafeInteger(pos)) {
        continue
      }
      if (pos < 0) {
        continue
      }
      const len = Number(mention.len)
      if (!Number.isSafeInteger(len)) {
        continue
      }
      if (len <= 0) {
        continue
      }
      if (pos + len > text.length) {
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
  }
  const isMentionedMe = mentions.some((mention) => mention.uid === zaloUid)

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
    ...(mentions.length > 0 ? { mentions } : {}),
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

const GROUP_EVENT_KINDS: Record<string, ZaloGroupEventType> = {
  join: "join",
  leave: "leave",
  remove_member: "remove_member",
  block_member: "block_member",
  add_admin: "add_admin",
  remove_admin: "remove_admin",
  update: "update",
  update_avatar: "update_avatar",
  join_request: "join_request",
}

const asTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return
  }
  const next = value.trim()
  return next.length > 0 ? next : undefined
}

const firstTrimmedString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    const next = asTrimmedString(value)
    if (next) {
      return next
    }
  }
}

/** Định danh ngắn của một payload khi ghi log (tin nhắn hoặc sự kiện nhóm). */
const describeWebhookPayload = (payload: WebhookPayload): string =>
  "messageId" in payload
    ? payload.messageId
    : `group:${payload.type}:${payload.groupId ?? "-"}`

/**
 * Chuẩn hoá một `group_event` của zca-js thành payload nhỏ, an toàn để gửi
 * sang builder. Hình dạng lạ (thiếu `type`/`groupId`, mảng thành viên hỏng) bị
 * cắt bỏ từng phần hoặc trả `null` — không bao giờ ném lỗi vào listener.
 */
export function normalizeGroupEvent(
  event: GroupEventLike,
  zaloUid: string,
  integrationId: string,
): NormalizedGroupEventPayload | null {
  if (!event || typeof event !== "object") {
    return null
  }
  const rawType = (event as { type?: unknown }).type
  if (typeof rawType !== "string" || rawType.length === 0) {
    return null
  }
  const data = (
    event.data && typeof event.data === "object" ? event.data : {}
  ) as Record<string, unknown>
  const groupId =
    asTrimmedString(data.groupId) ?? asTrimmedString(event.threadId)
  if (!groupId) {
    return null
  }
  const rawTime = Number(data.time)
  /**
   * `time` của Zalo có thể lệch tương lai (đồng hồ thiết bị). Kẹp về hiện tại:
   * một mốc tương lai sẽ khoá mọi sự kiện thật thành "cũ" và chặn cả snapshot
   * sửa lại, nên nhóm không bao giờ được cập nhật nữa.
   */
  const time =
    Number.isFinite(rawTime) && rawTime > 0
      ? Math.min(rawTime, Date.now())
      : Date.now()
  const updateMembers: NormalizedGroupEventMember[] = []
  if (Array.isArray(data.updateMembers)) {
    for (const entry of data.updateMembers) {
      if (!entry || typeof entry !== "object") {
        continue
      }
      const member = entry as Record<string, unknown>
      const uid = asTrimmedString(member.id)
      if (!uid) {
        continue
      }
      const displayName = asTrimmedString(member.dName)
      const avatar = firstTrimmedString(member.avatar, member.avatar_25)
      updateMembers.push({
        uid,
        ...(displayName ? { displayName } : {}),
        ...(avatar ? { avatar } : {}),
      })
    }
  }
  const groupName = asTrimmedString(data.groupName)
  const avatar = firstTrimmedString(data.fullAvt, data.avt)
  const creatorId = asTrimmedString(data.creatorId)
  const sourceId = asTrimmedString(data.sourceId)
  const version = asTrimmedString(data.version)
  return {
    eventType: "group_event",
    zaloUid,
    integrationId,
    type: GROUP_EVENT_KINDS[rawType] ?? "other",
    groupId,
    ...(groupName ? { groupName } : {}),
    ...(avatar ? { avatar } : {}),
    ...(creatorId ? { creatorId } : {}),
    updateMembers,
    time,
    ...(sourceId ? { sourceId } : {}),
    ...(version ? { version } : {}),
  }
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
  /** Đã từng nhận sự kiện `connected` — lần kế tiếp là kết nối lại. */
  hasConnectedBefore: boolean
  syncInProgress: boolean
  /** Tin builder chưa nhận, cũ nhất trước, xả dần sau lần gửi thành công kế tiếp. */
  pendingWebhooks: WebhookPayload[]
  drainingPending: boolean
  /** Tên và hình nhóm đã tra cho tin nhắn nhóm trực tiếp, khoá theo groupId. */
  groupMetadataCache: Map<
    string,
    { name?: string; avatar?: string; fetchedAt: number }
  >
  memberQueue: MemberQueueTask[]
  memberQueueSeq: number
  memberDraining: boolean
  memberCallTimestamps: number[]
  memberPausedUntil: number
  memberBackoffAttempt: number
  memberRefreshAttempts: Map<string, number>
  // The login currently running for this session, so a second `/accounts/start`
  // joins it instead of stopping the session mid-connect.
  connectPromise: Promise<void> | null
}

type WebhookDelivery = {
  delivered: boolean
  attempts: number
  /** Lỗi tạm thời (mạng, 429, 5xx), tức cùng body đó còn cơ hội được nhận sau. */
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
    /** Chỉ để test chạy nhanh: production chờ gần 2 phút cho cả thang thử lại. */
    webhookRetryDelaysMs?: readonly number[]
    /** Chỉ để test: production giữ cache 10 phút. */
    groupMetadataCacheTtlMs?: number
    memberCallsPerMinute?: number
    memberRefreshCooldownMs?: number
    memberRateWindowMs?: number
  }

  constructor(
    lockManager: RedisListenerLock,
    options: {
      maxAccounts: number
      defaultProxyUrl?: string
      defaultWebhookSecret?: string
      webhookRetryDelaysMs?: readonly number[]
      groupMetadataCacheTtlMs?: number
      memberCallsPerMinute?: number
      memberRefreshCooldownMs?: number
      memberRateWindowMs?: number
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
      hasConnectedBefore: false,
      syncInProgress: false,
      pendingWebhooks: [],
      drainingPending: false,
      groupMetadataCache: new Map(),
      memberQueue: [],
      memberQueueSeq: 0,
      memberDraining: false,
      memberCallTimestamps: [],
      memberPausedUntil: 0,
      memberBackoffAttempt: 0,
      memberRefreshAttempts: new Map(),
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

      api.listener.on("group_event", (event: GroupEventLike) => {
        this.forwardGroupEvent(session, event).catch(() => undefined)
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
        /**
         * Kết nối lại = có thể đã bỏ lỡ sự kiện nhóm trong lúc mất kết nối.
         * Gửi tín hiệu tổng hợp để builder xếp reconcile; lần kết nối đầu tiên
         * không cần vì Sync đã dựng roster.
         */
        const isReconnect = session.hasConnectedBefore
        session.hasConnectedBefore = true
        if (isReconnect) {
          this.forwardSessionReconnected(session).catch(() => undefined)
        }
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
    options?: ZaloGroupSnapshotOptions,
  ): Promise<ZaloGroupSnapshot> {
    const session = this.sessions.get(zaloUid)
    if (!session?.api || session.stopped || session.state !== "connected") {
      throw new SessionNotConnectedError(zaloUid)
    }
    const priority: MemberPriority = options?.priority ?? "interactive"
    const cooldownMs =
      this.options.memberRefreshCooldownMs ?? MEMBER_REFRESH_COOLDOWN_MS
    if (options?.refresh) {
      const lastAttempt = session.memberRefreshAttempts.get(groupId)
      const now = Date.now()
      if (lastAttempt !== undefined && now - lastAttempt < cooldownMs) {
        const until = new Date(lastAttempt + cooldownMs)
        throw new RefreshCooldownError(
          Math.max(1, Math.ceil((until.getTime() - now) / 1000)),
          until,
        )
      }
      session.memberRefreshAttempts.set(groupId, now)
    }

    return await this.enqueueMemberTask(session, priority, async () => {
      const activeSession = this.sessions.get(zaloUid)
      if (
        !activeSession?.api ||
        activeSession.stopped ||
        activeSession.state !== "connected"
      ) {
        throw new SessionNotConnectedError(zaloUid)
      }
      return await this.fetchGroupSnapshot(activeSession, groupId, priority)
    })
  }

  private enqueueMemberTask<T>(
    session: ManagedSession,
    priority: MemberPriority,
    run: () => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task: MemberQueueTask = {
        priority,
        seq: session.memberQueueSeq++,
        reject,
        run: async () => {
          try {
            resolve(await run())
          } catch (err) {
            reject(err)
          }
        },
      }
      session.memberQueue.push(task)
      session.memberQueue.sort(
        (a, b) =>
          MEMBER_PRIORITY_RANK[a.priority] - MEMBER_PRIORITY_RANK[b.priority] ||
          a.seq - b.seq,
      )
      this.drainMemberQueue(session).catch((err) => {
        logger.error({ err }, "Failed to drain Zalo member queue")
      })
    })
  }

  private async drainMemberQueue(session: ManagedSession): Promise<void> {
    if (session.memberDraining) {
      return
    }
    session.memberDraining = true
    try {
      while (!session.stopped && session.memberQueue.length > 0) {
        const task = session.memberQueue.shift()
        if (!task) {
          break
        }
        await task.run()
      }
    } finally {
      session.memberDraining = false
    }
  }

  private async consumeMemberCall(
    session: ManagedSession,
    priority: MemberPriority,
  ): Promise<void> {
    const now = Date.now()
    const windowMs = this.options.memberRateWindowMs ?? MEMBER_CALL_WINDOW_MS
    const budget =
      this.options.memberCallsPerMinute ?? MEMBER_DEFAULT_CALLS_PER_MINUTE
    if (now < session.memberPausedUntil) {
      const waitMs = session.memberPausedUntil - now
      if (priority === "background") {
        throw new MemberRateLimitedError(Math.max(1, Math.ceil(waitMs / 1000)))
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    }
    session.memberCallTimestamps = session.memberCallTimestamps.filter(
      (timestamp) => Date.now() - timestamp < windowMs,
    )
    if (session.memberCallTimestamps.length >= budget) {
      const oldest = session.memberCallTimestamps[0] ?? Date.now()
      const waitMs = Math.max(1, oldest + windowMs - Date.now())
      if (priority === "background") {
        throw new MemberRateLimitedError(Math.max(1, Math.ceil(waitMs / 1000)))
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      return this.consumeMemberCall(session, priority)
    }
    session.memberCallTimestamps.push(Date.now())
  }

  private async fetchGroupSnapshot(
    session: ManagedSession,
    groupId: string,
    priority: MemberPriority,
  ): Promise<ZaloGroupSnapshot> {
    const api = session.api
    if (!api) {
      throw new SessionNotConnectedError(session.input.zaloUid)
    }
    const zaloUid = session.input.zaloUid
    const callZalo = async <T>(call: () => Promise<T>): Promise<T> => {
      await this.consumeMemberCall(session, priority)
      try {
        const result = await call()
        session.memberBackoffAttempt = 0
        return result
      } catch (err) {
        if (isThrottleOrServerError(err)) {
          session.memberBackoffAttempt += 1
          const delay = Math.min(
            MEMBER_BACKOFF_MAX_MS,
            MEMBER_BACKOFF_BASE_MS * 2 ** (session.memberBackoffAttempt - 1),
          )
          session.memberPausedUntil = Date.now() + delay
          if (priority === "background" || isRateLimitError(err)) {
            throw new MemberRateLimitedError(
              Math.max(1, Math.ceil(delay / 1000)),
            )
          }
        }
        throw err
      }
    }

    const info = await callZalo(() => api.getGroupInfo([groupId]))
    const group = info.gridInfoMap?.[groupId]
    if (!group) {
      throw new GroupNotFoundError(zaloUid, groupId)
    }

    const memberIds = [
      ...(group.memberIds ?? []),
      ...(group.memVerList ?? []).map((entry) => entry.split("_")[0] ?? entry),
      ...(group.currentMems ?? []).map((m) => m.id),
    ]
    const uniqueIds = Array.from(new Set(memberIds.filter(Boolean)))
    const inlineProfiles = new Map(
      (group.currentMems ?? []).map((m) => [m.id, m]),
    )
    const creatorId = group.creatorId ? String(group.creatorId) : undefined
    const adminIds = Array.isArray(group.adminIds)
      ? group.adminIds.map((id) => String(id)).filter(Boolean)
      : []
    const rawTotal = Number(
      (group as unknown as { totalMember?: unknown }).totalMember,
    )
    const totalMember =
      Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : uniqueIds.length
    const hasMoreMember = (group as unknown as { hasMoreMember?: unknown })
      .hasMoreMember

    const members: ZaloGroupMember[] = []
    for (let i = 0; i < uniqueIds.length; i += GROUP_INFO_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + GROUP_INFO_CHUNK_SIZE)
      const res = await callZalo(() => api.getGroupMembersInfo(chunk))
      const profilesByUid = new Map(
        Object.entries(res.profiles ?? {}).map(([key, profile]) => [
          key.endsWith("_0") ? key.slice(0, -2) : key,
          profile,
        ]),
      )
      for (const uid of chunk) {
        const profile = profilesByUid.get(uid)
        const inline = inlineProfiles.get(uid)
        const displayName =
          profile?.displayName?.trim() ||
          profile?.zaloName?.trim() ||
          inline?.dName?.trim() ||
          inline?.zaloName?.trim() ||
          uid
        const zaloName =
          profile?.zaloName?.trim() || inline?.zaloName?.trim() || displayName
        const avatar =
          profile?.avatar?.trim() ||
          (inline as { avatar?: string } | undefined)?.avatar?.trim() ||
          undefined
        let role: ZaloGroupMemberRole = "member"
        if (creatorId && uid === creatorId) {
          role = "owner"
        } else if (adminIds.includes(uid)) {
          role = "admin"
        }
        members.push({
          uid,
          displayName,
          zaloName,
          ...(avatar ? { avatar } : {}),
          role,
        })
      }
    }

    const roleRank: Record<ZaloGroupMemberRole, number> = {
      owner: 0,
      admin: 1,
      member: 2,
    }
    members.sort(
      (a, b) =>
        roleRank[a.role] - roleRank[b.role] ||
        a.displayName.localeCompare(b.displayName, "vi", {
          sensitivity: "base",
        }),
    )

    const groupName = group.name?.trim() || `Group ${groupId}`
    const groupAvatar = group.avt?.trim()
    const returnedCount = members.length
    const isTruncated =
      totalMember > returnedCount ||
      Number(hasMoreMember) === 1 ||
      hasMoreMember === true

    return {
      group: {
        groupId,
        name: groupName,
        ...(groupAvatar ? { avatar: groupAvatar } : {}),
        totalMember,
        returnedCount,
        isTruncated,
        ...(creatorId ? { creatorId } : {}),
        adminIds,
      },
      members,
    }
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

    /** Duyệt tuần tự từng nhóm: builder đang hồi phục nên không được dội song song. */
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

    /** Gửi tuần tự: mỗi tin có thể phải chờ cả thang thử lại nên batch không được dội song song. */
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
      /**
       * Zalo chỉ đẩy một batch lịch sử đúng một lần. Giữ cờ thì lần `connected`
       * sau không xin lại và tin builder chưa nhận sẽ mất hẳn; xoá cờ thì lần
       * kết nối tới xin lại cả tài khoản, builder tự khử trùng theo `sourceId`.
       */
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
    const pendingMemberTasks = session.memberQueue.splice(0)
    for (const task of pendingMemberTasks) {
      task.reject(new SessionNotConnectedError(zaloUid))
    }
    if (session.pendingWebhooks.length > 0) {
      /** Hàng đợi thuộc phiên tích hợp đang dừng; giữ lại sẽ phát nhầm sang tích hợp mới. */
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

  async sendTyping(input: SendTypingInput): Promise<{ ok: true }> {
    const session = this.sessions.get(input.zaloUid)
    if (!session?.api || session.state !== "connected") {
      throw new SessionNotConnectedError(input.zaloUid)
    }

    const threadType =
      input.threadType === "group" ? ThreadType.Group : ThreadType.User

    await session.api.sendTypingEvent(input.threadId, threadType)
    return { ok: true }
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
   * Chuyển một sự kiện nhóm sang builder. Không gọi Zalo: tên/avatar thiếu thì
   * worker dựng placeholder và xếp reconcile có ngân sách sau.
   */
  private async forwardGroupEvent(
    session: ManagedSession,
    event: GroupEventLike,
  ): Promise<void> {
    if (session.stopped) {
      return
    }
    const { zaloUid, integrationId } = session.input
    const payload = normalizeGroupEvent(event, zaloUid, integrationId)
    if (!payload) {
      logger.warn(
        { zaloUid, type: (event as { type?: unknown }).type },
        "Ignored a malformed Zalo personal group event",
      )
      return
    }
    logger.info(
      {
        zaloUid,
        groupId: payload.groupId,
        eventType: payload.type,
        members: payload.updateMembers.length,
      },
      "Received Zalo personal group event",
    )
    await this.deliverWebhook(session, payload)
  }

  /**
   * Tín hiệu tổng hợp khi phiên kết nối lại: builder xếp reconcile ưu tiên thấp
   * cho các nhóm có thể đã bỏ lỡ sự kiện. Đi qua đúng đường webhook đã ký nên
   * cũng được xếp hàng chờ và gửi lại như tin nhắn.
   */
  private async forwardSessionReconnected(
    session: ManagedSession,
  ): Promise<void> {
    if (session.stopped) {
      return
    }
    const { zaloUid, integrationId } = session.input
    await this.deliverWebhook(session, {
      eventType: "group_event",
      zaloUid,
      integrationId,
      type: "reconnect",
      updateMembers: [],
      time: Date.now(),
    })
  }

  /**
   * Tên và hình Zalo giữ cho một nhóm, cache theo tài khoản trong 10 phút. Tra
   * lỗi thì không cache để tin kế tiếp thử lại, và trả null để nơi gọi dùng
   * payload nguyên bản.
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

  /** Gửi một payload; builder từ chối hẳn (4xx khác 429) thì bỏ, vì gửi lại y nguyên cũng bị từ chối. */
  private async deliverWebhook(
    session: ManagedSession,
    payload: WebhookPayload,
  ): Promise<boolean> {
    const { webhookUrl, webhookSecret } = session.input
    /**
     * Hàng đợi còn tin nghĩa là builder đang lỗi: chỉ thử một lần rồi xếp vào
     * hàng, nếu không một batch 150 tin sẽ giữ luồng hàng giờ.
     */
    const maxAttempts = session.pendingWebhooks.length > 0 ? 1 : undefined
    const delivery = await this.forwardWebhook(
      webhookUrl,
      webhookSecret ?? this.options.defaultWebhookSecret,
      payload,
      maxAttempts,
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
    payload: WebhookPayload,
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
   * Gửi lại những tin builder đã bỏ lỡ, cũ nhất trước, để hội thoại vẫn được
   * tạo từ tin mở đầu. `drainingPending` gộp các lần xả chồng nhau để giữ thứ
   * tự đó; lỗi tạm thời thì dừng và giữ phần còn lại, còn lỗi vĩnh viễn thì bỏ
   * đúng tin đó để nó không chặn hàng đợi mãi.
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
          /** Bỏ tin bị từ chối vĩnh viễn và ghi lại mã tin để còn truy vết. */
          logger.warn(
            {
              zaloUid: session.input.zaloUid,
              messageId: describeWebhookPayload(next),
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
    /**
     * Batch lịch sử bị mất đã xoá `initialSyncDone`, nhưng xoá cờ chỉ có tác
     * dụng ở lần `connected` sau — mà phiên thường vẫn đang kết nối vì builder
     * mới là bên sập. Builder vừa trả lời được thì xin lại lịch sử ngay.
     */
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
   * Gửi một payload tới builder, thử lại lỗi tạm thời (mạng, 429, 5xx) theo
   * giãn cách tăng dần. Body dựng một lần nên mọi lần thử mang đúng một
   * `messageId` để builder khử trùng theo `sourceId`; 4xx khác là vĩnh viễn vì
   * gửi lại chỉ làm chậm các tin phía sau.
   */
  private async forwardWebhook(
    webhookUrl: string,
    secret: string | undefined,
    payload: WebhookPayload,
    maxAttemptsOverride?: number,
  ): Promise<WebhookDelivery> {
    const body = JSON.stringify(payload)
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    }
    if (secret) {
      headers["X-Zalo-Personal-Signature"] = signWebhookPayload(body, secret)
    }

    if (!isHttpWebhookUrl(webhookUrl)) {
      logger.error(
        {
          zaloUid: payload.zaloUid,
          payloadId: describeWebhookPayload(payload),
        },
        "Refusing to deliver to a webhook URL that is not http(s)",
      )
      return { delivered: false, attempts: 0, retryable: false }
    }

    const delays = this.options.webhookRetryDelaysMs ?? WEBHOOK_RETRY_DELAYS_MS
    const maxAttempts = maxAttemptsOverride ?? delays.length + 1
    let attempts = 0
    let lastStatus: number | undefined

    while (attempts < maxAttempts) {
      attempts += 1
      let retryable = true
      try {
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
              payloadId: describeWebhookPayload(payload),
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
            payloadId: describeWebhookPayload(payload),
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
        payloadId: describeWebhookPayload(payload),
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
