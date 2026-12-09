/** Conversation AI pause route paths shared by route definitions and authorization gates. */
export const AI_PAUSE_CONVERSATION_PRIVATE_PATH =
  "/workspaces/{workspaceId}/conversations/{conversationId}/ai-pause"
export const AI_PAUSE_CONVERSATION_TOKEN_PATH =
  "/v1/conversations/{conversationId}/ai-pause"

/** Bulk state reads use POST because the id list is a body, but they write nothing. */
export const AI_PAUSE_STATES_PRIVATE_POST_PATH =
  "/workspaces/{workspaceId}/conversations/ai-pause/states"
export const AI_PAUSE_STATES_TOKEN_PATH = "/v1/conversations/ai-pause/states"
