import type { AiDraftModel } from "@inboxos.io/database/types"

/**
 * The public shape of one draft. `workspaceId` is deliberately left out (the
 * caller's token already names the workspace, and no public response may leak
 * it) and `updatedAt` is an internal bookkeeping column.
 */
export const toAiDraftResource = (draft: AiDraftModel) => ({
  id: draft.id,
  conversationId: draft.conversationId,
  triggerMessageId: draft.triggerMessageId,
  content: draft.content,
  status: draft.status,
  skipReason: draft.skipReason,
  reason: draft.reason,
  sentMessageId: draft.sentMessageId,
  aiAgentId: draft.aiAgentId,
  createdAt: draft.createdAt,
  resolvedAt: draft.resolvedAt,
})
