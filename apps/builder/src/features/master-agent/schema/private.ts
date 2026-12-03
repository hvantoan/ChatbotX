import {
  aiAgentProviderModels,
  masterAgentPageContextSchema,
} from "@inboxos.io/database/partials"
import z from "zod"
import { masterAgentSessionResource } from "./public"

const workspaceScoped = z.object({ workspaceId: z.string().trim().min(1) })

export const sendMasterAgentMessagePrivateRequest = workspaceScoped.extend({
  message: z.string().trim().min(1).max(8000),
  sessionId: z.string().trim().min(1).optional(),
  context: masterAgentPageContextSchema.optional(),
})

export const listMasterAgentSessionsPrivateRequest = workspaceScoped.extend({
  q: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
})

export const getMasterAgentSessionPrivateRequest = workspaceScoped.extend({
  sessionId: z.string().trim().min(1),
})

export const masterAgentWorkspaceRequest = workspaceScoped

export const masterAgentPendingActionIdRequest = workspaceScoped.extend({
  actionId: z.string().trim().min(1),
})

export const updateMasterAgentConfigPrivateRequest = workspaceScoped.extend({
  enabled: z.boolean(),
  autoApproveDiff: z.boolean(),
  prompt: z.string().trim().max(10_000).nullable(),
  llmModels: aiAgentProviderModels,
  classifyModels: aiAgentProviderModels,
})

/** The private session resource is the public shape unchanged. */
export const masterAgentChatSessionResource = masterAgentSessionResource
