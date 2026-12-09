import { zodBigintAsString } from "@inboxos.io/utils"
import z from "zod"

/**
 * Session (builder) request schemas: the public ones plus the `workspaceId` the
 * session middleware authorizes. Kept apart so `schema/public.ts` never grows a
 * `workspaceId` field that the workspace-token API neither accepts nor returns.
 */

export const aiPauseWorkspaceIdParam = z.object({
  workspaceId: zodBigintAsString(),
})

export const conversationAiPausePrivateParam = z.object({
  workspaceId: zodBigintAsString(),
  conversationId: zodBigintAsString(),
})

export const listConversationAiPausePrivateRequest = z.object({
  workspaceId: zodBigintAsString(),
  conversationIds: z.array(zodBigintAsString()).min(1).max(100),
})

export const aiPauseInboxPrivateParam = z.object({
  workspaceId: zodBigintAsString(),
  inboxId: zodBigintAsString(),
})
