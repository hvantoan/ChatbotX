"use client"

import { useQuery } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

export type AiPauseReason =
  | "kill_switch"
  | "schedule"
  | "conversation"
  | "channel_default"
  | "workspace_default"

/** The slice of the `getConversationState` answer the inbox renders. */
export type AiPauseStateView = {
  paused: boolean
  reason: AiPauseReason | null
  resumeAt: Date | string | null
}

export type EffectiveAiPauseState = {
  paused: boolean
  reason: AiPauseReason | null
  resumeAtMs: number | null
}

/**
 * A timed pause whose instant has passed reads as running even before the
 * next refetch proves it — the resolver already answers that way, this only
 * bridges the gap between the stored answer and the wall clock.
 */
export function effectiveAiPause(
  state: AiPauseStateView,
  nowMs: number,
): EffectiveAiPauseState {
  const resumeAtMs = state.resumeAt ? new Date(state.resumeAt).getTime() : null
  if (
    !state.paused ||
    (resumeAtMs !== null && Number.isFinite(resumeAtMs) && resumeAtMs <= nowMs)
  ) {
    return { paused: false, reason: null, resumeAtMs: null }
  }
  return {
    paused: true,
    reason: state.reason,
    resumeAtMs: Number.isFinite(resumeAtMs ?? Number.NaN) ? resumeAtMs : null,
  }
}

/**
 * One conversation's AI pause state, refreshed on a 30s poll: the worker
 * settles expired pauses every minute and produces drafts asynchronously, so
 * the badge must move without the agent doing anything (CB-71 R5). The poll
 * is the cheapest mechanism that covers both — no new realtime subscription.
 */
export function useConversationAiPause(
  workspaceId: string,
  conversationId: string,
  options?: { enabled?: boolean },
) {
  return useQuery(
    orpc.aiPauseAPIs.getConversationState.queryOptions({
      input: { workspaceId, conversationId },
      enabled:
        Boolean(workspaceId && conversationId) && (options?.enabled ?? true),
      refetchInterval: 30_000,
      retry: false,
    }),
  )
}
