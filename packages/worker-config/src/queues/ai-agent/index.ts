import { masterAgentPageContextSchema } from "@inboxos.io/database/partials"
import { Queue } from "bullmq"
import { z } from "zod"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"
import type { IntegrationJobProcessCommentAutomation } from "../integration"

export const AI_FILES_DEFAULT_CHUNK_SIZE = 1000
export const AI_FILES_DEFAULT_OVERLAP_SIZE = 200

/**
 * BullMQ priority for the per-chunk embedding jobs of an AI file. Every chunk
 * is its own job on the shared `aiAgent` queue, so a file with thousands of
 * chunks would otherwise hold live conversation replies behind it. Jobs
 * without a priority run first. Same band as `BROADCAST_SEND_PRIORITY` and
 * ahead of `MISSED_COMMENT_REPLAY_PRIORITY`: knowledge a user just uploaded is
 * wanted sooner than catch-up replays.
 */
export const AI_FILE_EMBEDDING_PRIORITY = 5

export const AIJobAction = {
  processAIFile: "processAIFile",
  processPendingEmbedding: "processPendingEmbedding",
  summarizeConversation: "summarizeConversation",
  processConversationSource: "processConversationSource",
  processConversationSourceEmbedding: "processConversationSourceEmbedding",
  processAutomatedResponse: "processAutomatedResponse",
  processHandoffReentry: "processHandoffReentry",
  commentAIReply: "commentAIReply",
  commentModeration: "commentModeration",
  processStoryReplyAutomation: "processStoryReplyAutomation",
  processStoryMentionAutomation: "processStoryMentionAutomation",
  processMasterAgent: "processMasterAgent",
  aiStyleLearnDraft: "aiStyleLearnDraft",
  replyIfUnreplied: "replyIfUnreplied",
  generateAiDraft: "generateAiDraft",
} as const

export const aiJobSummarizeConversationDataSchema = z.object({
  conversationId: z.string().min(1),
})

const aiJobProcessFileSchema = z.object({
  type: z.literal(AIJobAction.processAIFile),
  data: z.object({ aiFileId: z.string().min(1) }),
})

const aiJobProcessPendingEmbeddingSchema = z.object({
  type: z.literal(AIJobAction.processPendingEmbedding),
  data: z.object({ aiEmbeddingId: z.string().min(1) }),
})

const aiJobSummarizeConversationSchema = z.object({
  type: z.literal(AIJobAction.summarizeConversation),
  data: aiJobSummarizeConversationDataSchema,
})

const aiJobProcessConversationSourceSchema = z.object({
  type: z.literal(AIJobAction.processConversationSource),
  data: z.object({ sourceId: z.string().min(1) }),
})

const aiJobProcessConversationSourceEmbeddingSchema = z.object({
  type: z.literal(AIJobAction.processConversationSourceEmbedding),
  data: z.object({ conversationEmbeddingId: z.string().min(1) }),
})

const aiJobProcessAutomatedResponseSchema = z.object({
  type: z.literal(AIJobAction.processAutomatedResponse),
  data: z.object({
    conversationId: z.string().min(1),
    contactInboxId: z.string().min(1),
    messageId: z.string().min(1),
  }),
})

const aiJobProcessHandoffReentrySchema = z.object({
  type: z.literal(AIJobAction.processHandoffReentry),
  data: z.object({
    conversationId: z.string().min(1),
    contactInboxId: z.string().min(1),
    messageId: z.string().min(1),
  }),
})

const aiJobCommentAIReplySchema = z.object({
  type: z.literal(AIJobAction.commentAIReply),
  data: z.object({
    automationId: z.string().min(1),
    integrationType: z.string().min(1),
    integrationIdentifier: z.string().min(1),
    workspaceId: z.string().min(1),
    conversationId: z.string().min(1),
    contactInboxId: z.string().min(1),
    commentId: z.string().min(1),
    agentId: z.string().min(1),
    replyChannel: z.enum(["public", "private"]),
    channelType: z.enum([
      "messenger",
      "instagram",
      "instagramFacebook",
      "threads",
      "tiktok",
    ]),
    message: z.string().optional(),
    parentMessageId: z.string().nullable().optional(),
    parentMessageCreatedAt: z.string().nullable().optional(),
    // Dedup row written by `processCommentAutomation` when it enqueued this
    // job. Carried so a job that bails out without delivering anything can roll
    // it back instead of leaving the contact blocked forever by
    // `replyOncePerUserPerPost`. Built once at dispatch, never recomposed here.
    commentDedup: z
      .object({
        automationId: z.string().min(1),
        contactId: z.string().min(1),
        postId: z.string().min(1),
        workspaceId: z.string().min(1),
      })
      .optional(),
  }),
})

/**
 * AI moderation of one comment for one automation. `commentAutomation` is the
 * original `processCommentAutomation` payload: a comment the AI clears is
 * re-run through that job for `automationId` only, with `moderationChecked`.
 */
const aiJobCommentModerationSchema = z.object({
  type: z.literal(AIJobAction.commentModeration),
  data: z.object({
    automationId: z.string().min(1),
    workspaceId: z.string().min(1),
    commentId: z.string().min(1),
    messageId: z.string().min(1),
    messageCreatedAt: z.string().min(1),
    commentAutomation: z.custom<IntegrationJobProcessCommentAutomation["data"]>(
      (value) => typeof value === "object" && value !== null,
    ),
  }),
})

const aiJobProcessStoryReplyAutomationSchema = z.object({
  type: z.literal(AIJobAction.processStoryReplyAutomation),
  data: z.object({
    workspaceId: z.string().min(1),
    conversationId: z.string().min(1),
    contactInboxId: z.string().min(1),
    messageId: z.string().min(1),
    storyId: z.string().min(1),
    storyUrl: z.string().optional(),
    message: z.string().optional(),
    channelType: z.enum(["instagram", "instagramFacebook"]),
  }),
})

const aiJobProcessStoryMentionAutomationSchema = z.object({
  type: z.literal(AIJobAction.processStoryMentionAutomation),
  data: z.object({
    workspaceId: z.string().min(1),
    conversationId: z.string().min(1),
    contactInboxId: z.string().min(1),
    messageId: z.string().min(1),
    channelType: z.enum(["instagram", "instagramFacebook"]),
  }),
})

/**
 * One Master Agent turn. `messageId` is the pending assistant row the write
 * path inserted: the consumer fills it in when the agent finishes, so a client
 * polling the session sees the reply without a second history row.
 */
const aiJobProcessMasterAgentSchema = z.object({
  type: z.literal(AIJobAction.processMasterAgent),
  data: z.object({
    workspaceId: z.string().min(1),
    sessionId: z.string().min(1),
    messageId: z.string().min(1),
    /**
     * Who started the chat — exactly one of the two. The worker mints the
     * turn's short-lived credential with it, so member chats act with the
     * member's permissions and token chats with the token's scopes.
     */
    memberId: z.string().nullable().default(null),
    tokenId: z.string().nullable().default(null),
    /**
     * The page the operator was on when they sent the turn. Passed through to
     * the worker's router prompt; never resource data.
     */
    context: masterAgentPageContextSchema.nullable().default(null),
  }),
})

const aiJobStyleLearnDraftSchema = z.object({
  type: z.literal(AIJobAction.aiStyleLearnDraft),
  data: z.object({
    workspaceId: z.string().min(1),
    draftId: z.string().min(1),
    resolution: z.enum(["used", "edited"]),
    sentText: z.string().optional(),
  }),
})

const aiJobReplyIfUnrepliedSchema = z.object({
  type: z.literal(AIJobAction.replyIfUnreplied),
  data: z.object({
    workspaceId: z.string().min(1),
    conversationId: z.string().min(1),
  }),
})

const aiJobGenerateAiDraftSchema = z.object({
  type: z.literal(AIJobAction.generateAiDraft),
  data: z.object({
    workspaceId: z.string().min(1),
    conversationId: z.string().min(1),
    triggerMessageId: z.string().min(1).optional(),
  }),
})

export const aiJobDataSchema = z.discriminatedUnion("type", [
  aiJobProcessFileSchema,
  aiJobProcessPendingEmbeddingSchema,
  aiJobSummarizeConversationSchema,
  aiJobProcessConversationSourceSchema,
  aiJobProcessConversationSourceEmbeddingSchema,
  aiJobProcessAutomatedResponseSchema,
  aiJobProcessHandoffReentrySchema,
  aiJobCommentAIReplySchema,
  aiJobCommentModerationSchema,
  aiJobProcessStoryReplyAutomationSchema,
  aiJobProcessStoryMentionAutomationSchema,
  aiJobProcessMasterAgentSchema,
  aiJobStyleLearnDraftSchema,
  aiJobReplyIfUnrepliedSchema,
  aiJobGenerateAiDraftSchema,
])

export type AIJobData = z.infer<typeof aiJobDataSchema>
export type AIJobProcessFile = z.infer<typeof aiJobProcessFileSchema>
export type AIJobProcessPendingEmbedding = z.infer<
  typeof aiJobProcessPendingEmbeddingSchema
>
export type AIJobSummarizeConversation = z.infer<
  typeof aiJobSummarizeConversationSchema
>
export type AIJobProcessConversationSource = z.infer<
  typeof aiJobProcessConversationSourceSchema
>
export type AIJobProcessConversationSourceEmbedding = z.infer<
  typeof aiJobProcessConversationSourceEmbeddingSchema
>
export type AIJobProcessAutomatedResponse = z.infer<
  typeof aiJobProcessAutomatedResponseSchema
>
export type AIJobProcessHandoffReentry = z.infer<
  typeof aiJobProcessHandoffReentrySchema
>
export type AIJobCommentAIReply = z.infer<typeof aiJobCommentAIReplySchema>
export type AIJobCommentModeration = z.infer<
  typeof aiJobCommentModerationSchema
>
export type AIJobProcessStoryReplyAutomation = z.infer<
  typeof aiJobProcessStoryReplyAutomationSchema
>
export type AIJobProcessStoryMentionAutomation = z.infer<
  typeof aiJobProcessStoryMentionAutomationSchema
>
export type AIJobProcessMasterAgent = z.infer<
  typeof aiJobProcessMasterAgentSchema
>
export type AIJobStyleLearnDraft = z.infer<typeof aiJobStyleLearnDraftSchema>
export type AIJobReplyIfUnreplied = z.infer<typeof aiJobReplyIfUnrepliedSchema>
export type AIJobGenerateAiDraft = z.infer<typeof aiJobGenerateAiDraftSchema>

export const AI_STYLE_LEARN_PRIORITY = AI_FILE_EMBEDDING_PRIORITY + 2

export const aiAgentQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<AIJobData>(queueNames.enum.aiAgent, {
      connection: getQueueConnection(queueNames.enum.aiAgent),
      defaultJobOptions,
    })
