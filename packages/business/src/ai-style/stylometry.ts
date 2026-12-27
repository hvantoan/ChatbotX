import type { AiStyleMetrics } from "@inboxos.io/database/partials"

export type StyleRawMessage = {
  id: string
  createdAt: Date
  messageType: "incoming" | "outgoing" | "activity"
  senderType: "bot" | "contact" | "system" | "user" | "api"
  senderId: string | null
  text: string | null
}

export type StyleConversationTurn = {
  customerText: string
  customerMessageIds: string[]
  agentBubbles: string[]
  agentMessageIds: string[]
  agentPausesMs: number[]
  agentSenderId: string
  occurredAt: Date
}

const BURST_WINDOW_MS = 60_000
const NOISE_TEXT_REGEX = /^(?:ok|oke|okie|ừ|ừm|uh|uhm|vâng|dạ|\.+|\?+|!+|-+)$/i
const EMOJI_REGEX = /\p{Extended_Pictographic}/gu
const GREETING_REGEX = /chào|hi|hello|dạ/i
const CLOSING_REGEX = /nhắn|hỗ trợ|nhé|nha|cảm ơn|ạ$/i
const REGEX_ESCAPE_REGEX = /[.*+?^${}()|[\]\\]/g

const SELF_PRONOUNS = ["em", "mình", "shop", "bên em", "bên mình", "tôi"]
const CUSTOMER_PRONOUNS = ["anh/chị", "chị", "anh", "bạn", "quý khách"]

/**
 * Gom các tin nhắn liên tiếp cùng phía (< 60 giây) thành cặp `(khách → trợ lý người thật)`.
 * Bắt buộc lọc `senderType === "user" && senderId !== null` để loại bỏ webhook echo của bot.
 */
export function buildStyleTurns(
  messages: StyleRawMessage[],
): StyleConversationTurn[] {
  const sorted = [...messages]
    .filter((m) => m.messageType === "incoming" || m.messageType === "outgoing")
    .filter((m) => Boolean(m.text?.trim()))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())

  const turns: StyleConversationTurn[] = []
  let pendingCustomer: StyleRawMessage[] = []
  let pendingAgent: StyleRawMessage[] = []

  const flush = () => {
    if (pendingCustomer.length > 0 && pendingAgent.length > 0) {
      const customerText = pendingCustomer
        .map((m) => (m.text ?? "").trim())
        .filter(Boolean)
        .join("\n")
      const agentBubbles = pendingAgent
        .map((m) => (m.text ?? "").trim())
        .filter(Boolean)
      const firstAgent = pendingAgent[0]
      if (
        firstAgent?.senderId &&
        !isNoiseText(customerText) &&
        agentBubbles.some((b) => !isNoiseText(b))
      ) {
        const pauses: number[] = []
        for (let i = 1; i < pendingAgent.length; i += 1) {
          const prev = pendingAgent[i - 1]
          const curr = pendingAgent[i]
          if (prev && curr) {
            pauses.push(
              Math.max(0, curr.createdAt.getTime() - prev.createdAt.getTime()),
            )
          }
        }
        turns.push({
          customerText,
          customerMessageIds: pendingCustomer.map((m) => m.id),
          agentBubbles,
          agentMessageIds: pendingAgent.map((m) => m.id),
          agentPausesMs: pauses,
          agentSenderId: firstAgent.senderId,
          occurredAt: firstAgent.createdAt,
        })
      }
    }
    pendingCustomer = []
    pendingAgent = []
  }

  for (const msg of sorted) {
    if (msg.messageType === "incoming" && msg.senderType === "contact") {
      if (pendingAgent.length > 0) {
        flush()
      }
      const last = pendingCustomer.at(-1)
      if (
        last &&
        msg.createdAt.getTime() - last.createdAt.getTime() > BURST_WINDOW_MS
      ) {
        pendingCustomer = []
      }
      pendingCustomer.push(msg)
      continue
    }

    if (
      msg.messageType === "outgoing" &&
      msg.senderType === "user" &&
      msg.senderId
    ) {
      if (pendingCustomer.length === 0) {
        continue
      }
      const lastAgent = pendingAgent.at(-1)
      if (
        lastAgent &&
        (msg.senderId !== lastAgent.senderId ||
          msg.createdAt.getTime() - lastAgent.createdAt.getTime() >
            BURST_WINDOW_MS)
      ) {
        flush()
        continue
      }
      pendingAgent.push(msg)
      continue
    }

    if (msg.messageType === "outgoing") {
      flush()
    }
  }
  flush()
  return turns
}

export function isNoiseText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 3) {
    return true
  }
  return NOISE_TEXT_REGEX.test(trimmed)
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0
  }
  return Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
}

function countWordMatches(text: string, words: string[]): Map<string, number> {
  const lower = text.toLowerCase()
  const counts = new Map<string, number>()
  for (const word of words) {
    const escaped = word.replace(REGEX_ESCAPE_REGEX, "\\$&")
    const matches = lower.match(
      new RegExp(`(^|[\\s,.!?])${escaped}($|[\\s,.!?])`, "g"),
    )
    if (matches && matches.length > 0) {
      counts.set(word, matches.length)
    }
  }
  return counts
}

/** Tính toán chỉ số phong cách L1 deterministic (0 token LLM). */
export function computeStylometryL1(
  turns: StyleConversationTurn[],
): AiStyleMetrics {
  if (turns.length === 0) {
    return {
      avgCharsPerBubble: 0,
      avgBubblesPerTurn: 1,
      medianPauseMs: 0,
      emojiRate: 0,
      topEmojis: [],
      usesPeriodAtEnd: false,
      pronounPair: { self: "em", customer: "anh/chị" },
      greetingPatterns: [],
      closingPatterns: [],
    }
  }

  let totalBubbles = 0
  let totalChars = 0
  let turnsWithEmoji = 0
  let bubblesEndingWithPeriod = 0
  const pauses: number[] = []
  const emojiCounts = new Map<string, number>()
  const selfCounts = new Map<string, number>()
  const customerCounts = new Map<string, number>()
  const greetings = new Map<string, number>()
  const closings = new Map<string, number>()

  for (const turn of turns) {
    totalBubbles += turn.agentBubbles.length
    pauses.push(...turn.agentPausesMs)
    let hasEmoji = false

    for (const [index, bubble] of turn.agentBubbles.entries()) {
      const trimmed = bubble.trim()
      totalChars += trimmed.length
      if (trimmed.endsWith(".")) {
        bubblesEndingWithPeriod += 1
      }
      const emojis = trimmed.match(EMOJI_REGEX) ?? []
      if (emojis.length > 0) {
        hasEmoji = true
        for (const e of emojis) {
          emojiCounts.set(e, (emojiCounts.get(e) ?? 0) + 1)
        }
      }
      for (const [word, count] of countWordMatches(trimmed, SELF_PRONOUNS)) {
        selfCounts.set(word, (selfCounts.get(word) ?? 0) + count)
      }
      for (const [word, count] of countWordMatches(
        trimmed,
        CUSTOMER_PRONOUNS,
      )) {
        customerCounts.set(word, (customerCounts.get(word) ?? 0) + count)
      }
      if (index === 0 && trimmed.length <= 80 && GREETING_REGEX.test(trimmed)) {
        greetings.set(trimmed, (greetings.get(trimmed) ?? 0) + 1)
      }
      if (
        index === turn.agentBubbles.length - 1 &&
        trimmed.length <= 100 &&
        CLOSING_REGEX.test(trimmed)
      ) {
        closings.set(trimmed, (closings.get(trimmed) ?? 0) + 1)
      }
    }

    if (hasEmoji) {
      turnsWithEmoji += 1
    }
  }

  const pickTop = (map: Map<string, number>, limit: number): string[] =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([k]) => k)

  return {
    avgCharsPerBubble:
      totalBubbles > 0 ? Math.round(totalChars / totalBubbles) : 0,
    avgBubblesPerTurn: Math.round((totalBubbles / turns.length) * 10) / 10,
    medianPauseMs: median(pauses),
    emojiRate: Math.round((turnsWithEmoji / turns.length) * 100) / 100,
    topEmojis: pickTop(emojiCounts, 5),
    usesPeriodAtEnd:
      totalBubbles > 0 ? bubblesEndingWithPeriod / totalBubbles >= 0.5 : false,
    pronounPair: {
      self: pickTop(selfCounts, 1)[0] ?? "em",
      customer: pickTop(customerCounts, 1)[0] ?? "anh/chị",
    },
    greetingPatterns: pickTop(greetings, 5),
    closingPatterns: pickTop(closings, 5),
  }
}
