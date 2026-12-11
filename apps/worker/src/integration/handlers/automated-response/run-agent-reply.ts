import {
  type ReplyByAIProps,
  type ReplyByAITurnResult,
  replyByAI,
} from "./replies"

/**
 * Single dispatch seam for the legacy Default AI Agent and a selected Global
 * Router agent. Keeping this wrapper means route-specific tracking context is
 * forwarded through every reply implementation without duplicating provider,
 * timeout, tool, rich-response, or fallback behavior.
 *
 * The turn result carries `outcome` as well as the reply, so a caller can tell
 * "every provider failed" from "the conversation stopped being the AI's to
 * answer mid-chain" (a human replied, paused the AI, or switched the bot off).
 */
export async function runAgentReply(
  input: ReplyByAIProps,
): Promise<ReplyByAITurnResult> {
  return await replyByAI(input)
}
