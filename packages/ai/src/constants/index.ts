import { z } from "zod"

export const helpTexts = {
  fileSearchNoResult: "No files matching the search query were found.",
  fileSearchFoundPrefix: (count: number) => `Found ${count} matching file(s):`,
  // MCP related texts
  jsonRpcVersion: "2.0",
  // File search tool descriptions
  fileSearchDescription:
    "Search the workspace's uploaded knowledge files for factual, private, or domain-specific information needed to answer the user. Use this when the answer may depend on uploaded files. Do NOT use for greetings, small talk, or casual salutations.",
  fileSearchQueryDescription: "Search keywords to find relevant information",
  fallbackLookup:
    "I've found some data, but I couldn't generate a complete answer yet. Could you please specify what you're looking for (price, size, color)?",
  toolOutputGuard: [
    "IMPORTANT RULES (REQUIRED):",
    "- Never send raw JSON or tool outputs directly to the user.",
    "- If you use a tool, summarize the result concisely in natural language.",
    "- Only provide the most relevant information the customer is asking for.",
  ].join("\n"),
  fabricationGuard: [
    "TOOL DATA RULES (REQUIRED):",
    "- Never fabricate, guess, or invent data — especially product names, prices, specifications, availability, or image URLs.",
    "- Only include image URLs that appear exactly in tool results. Never generate, guess, or modify image URLs.",
    "- Only include information that appears explicitly in tool results. If a tool returns no results, tell the user you could not find the information.",
  ].join("\n"),
  knowledgeBaseGuard: [
    "KNOWLEDGE BASE RULES (REQUIRED):",
    "- You MUST call search_knowledge_base BEFORE answering any question about products, services, prices, images, or company-specific details.",
    "- Do NOT use search_knowledge_base for greetings, small talk, or simple clarification.",
    "- If search_knowledge_base returns no results or insufficient information, tell the user you could not find matching information.",
  ].join("\n"),
  richResponseFormat: [
    "Output:",
    '{"messages":[...],"actions":[...]}',
    "",
    "messages[]:",
    "- integer 0-30 (delay seconds)",
    '- {"message":{"text":"..."}}',
    '- {"message":{"attachment":{"type":"image","payload":{"url":"..."}}}}',
    '- {"message":{"attachment":{"type":"template","payload":{"template_type":"button","text":"...","buttons":[{"type":"web_url","title":"...","url":"..."}]}}}}',
    '- {"message":{"attachment":{"type":"template","payload":{"template_type":"generic","elements":[{"title":"...","image_url":"...","buttons":[...]}]}}}}',
    '- {"message":{"text":"...","quick_replies":[{"content_type":"text","title":"...","payload":"..."}]}}',
    '- text, attachment, quick_replies MUST be inside "message" — never beside it.',
    "",
    "actions[]:",
    '- {"action":"add_tag","tag_name":"..."}',
    '- {"action":"remove_tag","tag_name":"..."}',
    '- {"action":"set_field_value","field_name":"...","value":"..."}',
    '- {"action":"unset_field_value","field_name":"..."}',
    '- {"action":"send_flow","flow_id":"..."}',
    '- {"action":"transfer_conversation_to","value":"human"}',
    '- {"action":"assign_conversation","admin_id":"..."}',
    '- {"action":"unassign_conversation"}',
    "",
    "Rules:",
    "- Root only has messages and actions.",
    "- Either array may be empty, but at least one must have an item.",
    "- Option question => quick_replies inside message + actions:[]",
    "- Add actions only after explicit confirmation or selection.",
    "- quick_replies <= 10, buttons <= 3, carousel elements <= 10. Titles <= 20 chars.",
    '- Postback payload = flow_id string OR JSON string {"actions":[...]}',
    "- No WhatsApp interactive/list/catalog/location payloads.",
    "- Output valid JSON only. No markdown fences, no prose outside JSON.",
    "- Balanced {} and [] — count every open bracket and close it.",
  ].join("\n"),
  summarizer: {
    previousSummary: (summary: string) =>
      `This is the previous summary of the conversation: "${summary}"`,
    latestMessages: "Here are the latest messages:",
    updateSummaryPrompt:
      "Please update the previous summary by incorporating the new information. Keep the summary concise and succinct (under 1000 characters), focusing on key information such as: customer name, issues encountered, needs, order status, and agreed decisions. Return the new summary.",
    conversationHistory: "Below is the conversation history:",
    newSummaryPrompt:
      "Please summarize the above conversation concisely and succinctly (under 1000 characters). Focus on key information such as: customer name, issues encountered, needs, order status, and agreed decisions. Return the summary.",
    shortenPrompt: (summary: string) =>
      `The following summary is too long: "${summary}". Please shorten it to under 1000 characters while still retaining the most important key points.`,
  },
} as const

export const mcpConstants = {
  protocolVersion: "2024-11-05",
  clientInfo: { name: "AhaChat-Worker", version: "1.0.0" },
  jsonRpcMethods: {
    initialize: "initialize",
    notificationsInitialized: "notifications/initialized",
    toolsList: "tools/list",
    toolsCall: "tools/call",
  },
} as const

export const aiTimeouts = {
  aiTotal: 120_000,
  aiStep: 60_000,
  aiChunk: 30_000,
  // Time to the first content chunk of each step; must stay below aiStep.
  aiFirstChunk: 30_000,
  httpDefault: 30_000,
  mcpList: 30_000,
  mcpCall: 60_000,
} as const

/**
 * Budget for ONE provider attempt inside a fallback chain (automated replies,
 * the AI agent runner and the generate-only comment/story replies). Every
 * attempt owns its own `AbortController`, so a hanging or very slow provider is
 * cut after 15s and the next one gets its turn, while the 30s total still
 * leaves room for a multi-step tool call to finish.
 *
 * Deliberately separate from `aiTimeouts`: those stay generous for heavy media
 * handlers (image analysis, transcription, master agent) that are not part of a
 * chat-reply failover chain.
 */
export const aiProviderAttemptTimeouts = {
  firstChunkMs: 15_000,
  chunkMs: 15_000,
  stepMs: 15_000,
  totalMs: 30_000,
} as const

/**
 * Hardest cap on how many providers one reply chain may attempt. This is what
 * makes `aiProviderChainTimeoutMs` a real bound rather than a guess: the Global
 * Router takes its distributed lock before an agent's provider list is
 * resolved, so it can only size the lease from this ceiling.
 */
export const AI_PROVIDER_CHAIN_MAX_ATTEMPTS = 5

/**
 * Backoff before each retry of the SAME provider, in order. A transient error
 * (rate limit, 5xx, timeout, empty completion, unparseable rich JSON) gets three
 * more attempts on that provider before the chain fails over, so the fallback
 * list is only spent once the provider is genuinely out of chances.
 *
 * Deliberately fixed rather than exponential: the numbers are the product
 * decision (5s → 30s → 90s), not an algorithm knob.
 */
export const AI_PROVIDER_RETRY_BACKOFF_MS = [5000, 30_000, 90_000] as const

/** How many extra attempts one provider gets after its first one. */
export const AI_PROVIDER_MAX_RETRIES = AI_PROVIDER_RETRY_BACKOFF_MS.length

/**
 * Worst-case wall clock of ONE provider: every attempt budget spent plus every
 * backoff waited, i.e. `4 * 30s + 5s + 30s + 90s = 245s`. Nothing may retry a
 * provider past this, or the fallback chain bound below stops being a bound.
 */
export const aiProviderRetryBudgetMs =
  aiProviderAttemptTimeouts.totalMs * (AI_PROVIDER_MAX_RETRIES + 1) +
  AI_PROVIDER_RETRY_BACKOFF_MS.reduce((total, delayMs) => total + delayMs, 0)

/**
 * Ceiling for a lock lease sized off the reply chain. The honest worst case is
 * `aiProviderRetryBudgetMs * AI_PROVIDER_CHAIN_MAX_ATTEMPTS` (about 20
 * minutes), but `redlock-universal`'s `using()` extends the lease in the
 * background while the callback runs, so the lease only has to outlive one
 * provider's retry budget. Keeping it bounded means a crashed worker releases a
 * redelivered message in minutes, not in twenty.
 */
export const AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS = 10 * 60_000

/**
 * Worst-case wall clock of one reply chain, used to size lock leases. Bounded
 * by {@link AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS}; the background extension keeps
 * the actual lease alive for a chain that legitimately runs longer.
 */
export const aiProviderChainTimeoutMs = Math.min(
  aiProviderRetryBudgetMs * AI_PROVIDER_CHAIN_MAX_ATTEMPTS,
  AI_PROVIDER_CHAIN_MAX_TIMEOUT_MS,
)

export const systemFunctionNames = {
  connectUserToHuman: "connect_user_to_human",
  documentReader: "document_reader",
  imageReader: "image_reader",
  urlContext: "url_context",
  webSearch: "web_search",
} as const

export const systemFunctionCatalog = {
  [systemFunctionNames.connectUserToHuman]: {
    id: systemFunctionNames.connectUserToHuman,
    capability: "handoff",
    description:
      "Transfer the current conversation to a human agent when the user explicitly asks for human support or the assistant cannot safely resolve the issue.",
  },
  [systemFunctionNames.documentReader]: {
    id: systemFunctionNames.documentReader,
    capability: "document_context",
    description:
      "Read and extract relevant context from user-uploaded documents in the current conversation.",
  },
  [systemFunctionNames.imageReader]: {
    id: systemFunctionNames.imageReader,
    capability: "image_context",
    description:
      "Analyze user-uploaded images in the current conversation and return visual context relevant to the query.",
  },
  [systemFunctionNames.urlContext]: {
    id: systemFunctionNames.urlContext,
    capability: "url_context",
    description:
      "Retrieve and summarize context from user-provided URLs for the current conversation.",
  },
  [systemFunctionNames.webSearch]: {
    id: systemFunctionNames.webSearch,
    capability: "web_search",
    description:
      "Search publicly available web information relevant to the user's request and summarize findings.",
  },
} as const

export const aiPolicies = {
  handoff: [
    "HANDOFF POLICY (REQUIRED):",
    `- Only call '${systemFunctionNames.connectUserToHuman}' if the user explicitly asks for a human agent OR if you cannot resolve the issue after 2-3 attempts.`,
    "- If the user's intent is ambiguous, ask for confirmation (e.g., 'Would you like to speak with a human agent?') before calling the tool.",
    "- Do NOT call this tool for greetings, small talk, or issues that can be resolved using other available tools.",
    "- After calling the tool, inform the user that they are being connected to a human agent.",
  ].join("\n"),
} as const

export const toolPrefixes = z.enum(["file", "fn", "mcp", "sys"])

export const MAX_CONVERSATION_HISTORY = 100
// Absolute ceiling on cached AI context history, enforced unconditionally in
// `appendHistory` regardless of summarizer health. Unlike
// `MAX_CONVERSATION_HISTORY` (which only triggers a summarize job), this is
// the last-resort guard against unbounded prompt growth if summarization is
// ever stuck/broken — 50% headroom above the trigger point so it never clips
// history while a healthy summarize job is still catching up asynchronously.
export const MAX_CONVERSATION_HISTORY_HARD_CAP = 150
export const MAX_SUMMARY_LENGTH = 1000
export const AI_MESSAGE_HISTORY_LOOKBACK_MS = 365 * 24 * 60 * 60 * 1000
