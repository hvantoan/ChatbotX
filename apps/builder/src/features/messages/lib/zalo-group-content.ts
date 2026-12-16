import { z } from "zod"

export const zaloGroupSenderSchema = z.object({
  uid: z.string(),
  name: z.string(),
  avatar: z.string().optional(),
  isSelf: z.boolean().optional(),
  kind: z.enum(["member", "self", "system"]).optional(),
})

export const zaloGroupMentionSchema = z.object({
  uid: z.string(),
  pos: z.number().int().nonnegative(),
  len: z.number().int().positive(),
  isAll: z.boolean().optional(),
  isMe: z.boolean().optional(),
})

export const zaloGroupContentSchema = z.object({
  zaloGroup: z.object({
    sender: zaloGroupSenderSchema,
    mentions: z.array(zaloGroupMentionSchema).default([]),
  }),
})

export type ZaloGroupContent = z.infer<typeof zaloGroupContentSchema>
export type ZaloGroupMention = z.infer<typeof zaloGroupMentionSchema>

export function getZaloGroupContent(
  contentAttributes: unknown,
): ZaloGroupContent["zaloGroup"] | undefined {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const parsed = zaloGroupContentSchema.safeParse(contentAttributes)
  return parsed.success ? parsed.data.zaloGroup : undefined
}

export type ZaloGroupTextSegment = {
  text: string
  mention?: {
    uid: string
    isMe: boolean
    isAll: boolean
  }
}

export function buildZaloGroupTextSegments(input: {
  text: string
  senderName: string
  mentions: ZaloGroupMention[]
}): ZaloGroupTextSegment[] {
  const { text, senderName, mentions } = input
  const senderPrefix = `[${senderName}] `
  const prefixLength =
    senderName && text.startsWith(senderPrefix) ? senderPrefix.length : 0
  const visibleLength = text.length - prefixLength
  if (visibleLength <= 0) {
    return []
  }
  const validMentions = mentions
    .filter(
      (mention) =>
        Number.isInteger(mention.pos) &&
        Number.isInteger(mention.len) &&
        mention.pos >= 0 &&
        mention.len > 0 &&
        mention.pos + mention.len <= text.length,
    )
    .map((mention) => ({
      ...mention,
      start: Math.max(mention.pos, prefixLength) - prefixLength,
      end: Math.min(mention.pos + mention.len, text.length) - prefixLength,
    }))
    .filter(
      (mention) =>
        mention.end > mention.start &&
        mention.start >= 0 &&
        mention.end <= visibleLength,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end)

  const segments: ZaloGroupTextSegment[] = []
  let cursor = 0
  for (const mention of validMentions) {
    if (mention.start < cursor) {
      continue
    }
    if (mention.start > cursor) {
      segments.push({
        text: text.slice(prefixLength + cursor, prefixLength + mention.start),
      })
    }
    segments.push({
      text: text.slice(
        prefixLength + mention.start,
        prefixLength + mention.end,
      ),
      mention: {
        uid: mention.uid,
        isMe: mention.isMe === true,
        isAll: mention.isAll === true || mention.uid === "-1",
      },
    })
    cursor = mention.end
  }
  if (cursor < visibleLength) {
    segments.push({
      text: text.slice(prefixLength + cursor),
    })
  }
  return segments
}

const WHITESPACE_RUN = /\s+/

export function senderInitials(name: string, uid: string): string {
  const source = name.trim() || uid
  const parts = source.split(WHITESPACE_RUN).filter(Boolean)
  if (parts.length === 0) {
    return "?"
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase()
  }
  return `${parts[0][0] ?? ""}${parts.at(-1)?.[0] ?? ""}`.toUpperCase()
}
