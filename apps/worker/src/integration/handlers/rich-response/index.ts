import { jsonrepair } from "jsonrepair"
import { z } from "zod"
import {
  MAX_BUTTON_LABEL_LENGTH,
  MAX_GENERIC_ELEMENT_TEXT_LENGTH,
} from "./constants"

const MARKDOWN_FENCE_BLOCK_RE = /```[a-z]*\s*([\s\S]*?)```/gi
// A stream cut mid-fence (finishReason "length") leaves the opener without a closer.
const DANGLING_MARKDOWN_FENCE_RE = /^```[a-z]*\s*([\s\S]*)$/i
const FIRST_JSON_OPENER_RE = /[[{]/

const delaySecondsSchema = z.number().int().min(0).max(30)

export const richActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add_tag"),
    tag_name: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal("remove_tag"),
    tag_name: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal("set_field_value"),
    field_name: z.string().trim().min(1).max(100),
    value: z.string().max(5000),
  }),
  z.object({
    action: z.literal("unset_field_value"),
    field_name: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal("send_flow"),
    flow_id: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("transfer_conversation_to"),
    value: z.literal("human"),
  }),
  z.object({
    action: z.literal("assign_conversation"),
    admin_id: z.string().trim().min(1),
  }),
  z.object({ action: z.literal("unassign_conversation") }),
])

const buttonSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .transform((v) => v.slice(0, MAX_BUTTON_LABEL_LENGTH)),
  type: z.enum(["web_url", "postback", "phone_number"]),
  url: z.url().optional(),
  payload: z.string().optional(),
})

const quickReplySchema = z.object({
  content_type: z.literal("text"),
  title: z
    .string()
    .trim()
    .min(1)
    .transform((v) => v.slice(0, MAX_BUTTON_LABEL_LENGTH)),
  payload: z.string().optional(),
})

const mediaAttachmentSchema = z.object({
  type: z.enum(["image", "video", "audio", "file"]),
  payload: z.object({ url: z.url() }),
})

const buttonTemplateSchema = z.object({
  // AI reasoning models sometimes emit "button" instead of "template" — normalise both
  type: z.enum(["template", "button"]).transform(() => "template" as const),
  payload: z.object({
    template_type: z.literal("button"),
    text: z.string().trim().min(1).max(1000),
    buttons: z.array(buttonSchema).max(3).default([]),
  }),
})

const genericTemplateSchema = z.object({
  type: z.literal("template"),
  payload: z.object({
    template_type: z.literal("generic"),
    image_aspect_ratio: z.enum(["horizontal", "square"]).optional(),
    elements: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(MAX_GENERIC_ELEMENT_TEXT_LENGTH),
          subtitle: z
            .string()
            .trim()
            .max(MAX_GENERIC_ELEMENT_TEXT_LENGTH)
            .optional(),
          image_url: z.url().optional(),
          buttons: z.array(buttonSchema).max(3).default([]),
        }),
      )
      .min(1)
      .max(10),
  }),
})

export const richMessengerMessageSchema = z
  .object({
    text: z.string().trim().min(1).max(1000).optional(),
    quick_replies: z.array(quickReplySchema).max(10).optional(),
    attachment: z
      .union([
        mediaAttachmentSchema,
        buttonTemplateSchema,
        genericTemplateSchema,
      ])
      .optional(),
  })
  .refine(
    (msg) =>
      msg.text != null || msg.quick_replies != null || msg.attachment != null,
    {
      message:
        "Message must have at least one of: text, quick_replies, attachment",
    },
  )

const richMessageSchema = z.union([
  delaySecondsSchema,
  // Auto-correct: weaker models sometimes place "quick_replies" beside "message" instead of inside it
  z
    .object({
      message: z.object({}).passthrough(),
      quick_replies: z.array(quickReplySchema).max(10),
    })
    .transform(({ message, quick_replies }) => ({
      message: richMessengerMessageSchema.parse({ ...message, quick_replies }),
    })),
  z.object({ message: richMessengerMessageSchema }),
  z.object({ messaging_product: z.literal("whatsapp") }).passthrough(),
  // AI reasoning models sometimes omit the "message" wrapper and output {"attachment":{...}} or
  // {"text":"..."} directly — normalise these to {"message":{...}}
  richMessengerMessageSchema.transform((v) => ({ message: v })),
])

export type RichResponseContext = {
  workspaceId: string
  conversationId: string
  contactId: string
  contactInboxId: string
  // The Inbox id (not the ContactInbox id) — carried alongside
  // contactInboxId/channel so the `add_tag` rich action (MEDIUM-a) can
  // resolve the WhatsApp integration for this conversation without an extra
  // contactInbox lookup, mirroring the flow-step `addContactTag` path.
  inboxId: string
  channel?: string
  executionId: string
  flowContextId: string
  flowVersionId?: string
}

export const richResponseSchema = z
  .object({
    messages: z.array(richMessageSchema).default([]),
    actions: z.array(richActionSchema).default([]),
  })
  .refine((value) => value.messages.length > 0 || value.actions.length > 0, {
    message: "Rich response must contain messages or actions",
  })

export type RichAction = z.infer<typeof richActionSchema>
export type RichMessengerMessage = z.infer<typeof richMessengerMessageSchema>
export type RichResponseItem = z.infer<typeof richMessageSchema>
export type ParsedRichResponse = z.infer<typeof richResponseSchema>

export type RichResponseParseResult =
  | { ok: true; data: ParsedRichResponse }
  | { ok: false; reason: "plain_text"; text: string }
  | { ok: false; reason: "invalid_json" | "schema_error"; text: string }

export function parseRichResponse(
  text: string,
  options: { truncated?: boolean } = {},
): RichResponseParseResult {
  const trimmed = text.trim()
  if (!trimmed) {
    return { ok: false, reason: "invalid_json", text }
  }

  // The provider hit its output-token ceiling: the text is a prefix of the real
  // answer, so a complete-looking document may still be missing actions. Treat
  // it as a model failure (CB-77 retries / fails over) instead of acting on it.
  if (options.truncated) {
    return { ok: false, reason: "invalid_json", text }
  }

  const candidate = extractJsonCandidate(trimmed)
  if (!candidate) {
    return { ok: false, reason: "plain_text", text }
  }

  const parsed = parseJsonCandidate(candidate)
  if (!parsed.ok) {
    return { ok: false, reason: "invalid_json", text }
  }

  const result = richResponseSchema.safeParse(parsed.value)
  if (!result.success) {
    return { ok: false, reason: "schema_error", text }
  }

  return { ok: true, data: result.data }
}

/**
 * Locates the JSON document inside a reply that may carry explanatory prose
 * and/or markdown fences around it. Returns `undefined` when the reply holds no
 * JSON structure at all, i.e. a genuine plain-text answer.
 */
function extractJsonCandidate(text: string): string | undefined {
  const body = extractFencedBody(text) ?? text
  const openerIndex = body.search(FIRST_JSON_OPENER_RE)
  if (openerIndex === -1) {
    // No object/array. A bare JSON scalar (`"Hello"`, `42`) is still model
    // JSON, so keep it out of the plain-text path instead of sending its
    // syntax to the customer.
    return tryParseJson(body).ok ? body.trim() : undefined
  }
  // Prose before the document ("Here is your response: {...}") is dropped; the
  // balanced-prefix scan below drops prose after it.
  return body.slice(openerIndex).trim()
}

function extractFencedBody(text: string): string | undefined {
  const bodies: string[] = []
  for (const match of text.matchAll(MARKDOWN_FENCE_BLOCK_RE)) {
    const body = match[1]?.trim()
    if (body) {
      bodies.push(body)
    }
  }
  const danglingBody = text.match(DANGLING_MARKDOWN_FENCE_RE)?.[1]?.trim()
  if (danglingBody) {
    bodies.push(danglingBody)
  }
  if (bodies.length === 0) {
    return
  }
  return bodies.find(startsWithJsonOpener) ?? bodies[0]
}

function startsWithJsonOpener(text: string): boolean {
  const first = text.at(0)
  return first === "{" || first === "["
}

type JsonParseOutcome = { ok: true; value: unknown } | { ok: false }

function parseJsonCandidate(candidate: string): JsonParseOutcome {
  const wholeParse = tryParseJson(candidate)
  if (wholeParse.ok) {
    return wholeParse
  }

  // A balanced prefix means the model finished the document and only added
  // trailing prose after it ("...}  Hope that helps!").
  const balancedPrefix = extractJsonPrefix(candidate)
  if (!balancedPrefix) {
    // No balanced document: the output is truncated or structurally broken.
    // `jsonrepair` would synthesize the missing closing braces for us and hand
    // back partial `actions`, so it must never see this text (CB-81 / D3).
    return { ok: false }
  }

  const prefixParse = tryParseJson(balancedPrefix)
  if (prefixParse.ok) {
    return prefixParse
  }

  // Balanced but with a syntax error inside (trailing comma, single quotes,
  // raw newline in a string). Repair cannot invent missing structure here, so
  // it only normalises what the model already closed (CB-81 / D1).
  return tryParseRepairedJson(balancedPrefix)
}

function tryParseJson(text: string): JsonParseOutcome {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function tryParseRepairedJson(text: string): JsonParseOutcome {
  try {
    return { ok: true, value: JSON.parse(jsonrepair(text)) }
  } catch {
    return { ok: false }
  }
}

function extractJsonPrefix(text: string): string | undefined {
  const trimmed = text.trimStart()
  const opener = trimmed.at(0)
  if (opener !== "{" && opener !== "[") {
    return
  }

  const stack: string[] = []
  let inString = false
  let escaped = false

  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]

    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === "\\") {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
      continue
    }

    if (char === "{" || char === "[") {
      stack.push(char === "{" ? "}" : "]")
      continue
    }

    if (char === "}" || char === "]") {
      if (stack.pop() !== char) {
        return
      }

      if (stack.length === 0) {
        return trimmed.slice(0, index + 1)
      }
    }
  }
}
