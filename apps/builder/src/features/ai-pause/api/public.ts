import {
  aiDraftService,
  aiPauseService,
  resolvePauseUntil,
} from "@inboxos.io/business"
import { validationException } from "@inboxos.io/business/errors"
import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  AI_PAUSE_CONVERSATION_TOKEN_PATH,
  AI_PAUSE_STATES_TOKEN_PATH,
} from "../lib/api-paths"
import { toAiDraftResource } from "../lib/to-resource"
import {
  aiDraftSchema,
  aiPauseChannelSettingsResponse,
  aiPauseConversationStateResponse,
  aiPauseInboxIdParam,
  aiPauseKillSwitchResponse,
  conversationAiPauseIdParam,
  enableAiPauseKillSwitchRequest,
  generateAiDraftRequest,
  generateAiDraftResponse,
  latestAiDraftResponse,
  listAiDraftQueueRequest,
  listAiDraftQueueResponse,
  listAiDraftsRequest,
  listAiDraftsResponse,
  listConversationAiPauseRequest,
  listConversationAiPauseResponse,
  markAiDraftRequest,
  setAiPauseChannelSettingsRequest,
  setConversationAiPauseRequest,
  setWorkspaceAiPauseSettingsRequest,
  workspaceAiPauseSettingsResponse,
} from "../schema/public"

/**
 * The AI pause surface: "is the AI allowed to reply right now, and why not?",
 * the settings that drive it, the workspace kill switch and the drafts the AI
 * produced while paused.
 *
 * Every route here is workspace-level: the workspace token (or MCP OAuth
 * principal) decides which workspace, and the token scope decides which area
 * (`inbox` for conversations and drafts, `settings` for the switches). A member
 * credential can only reach the routes on the mobile allowlist; the session API
 * (`api/private.ts`) is where a person's own inbox permissions are enforced.
 */
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("inbox")
const settingsTokenAuthAPI = workspaceTokenAuthAPIForScope("settings")

const AI_PAUSE_SEMANTICS =
  "The AI is paused when the workspace kill switch is on, when a configured working-hours schedule says so, or when the conversation's own state says so; otherwise the channel default applies, then the workspace default. A configured schedule pauses inside its open hours unless its direction says otherwise."

export const aiPausePublicRouter = {
  getConversationState: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: AI_PAUSE_CONVERSATION_TOKEN_PATH,
      summary: "Get conversation AI pause state",
      description: `Returns whether the AI may reply to this conversation right now, which source decided it, and when the pause lifts on its own. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
    })
    .input(conversationAiPauseIdParam)
    .output(aiPauseConversationStateResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      aiPauseService.getConversationState({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
      }),
    ),

  setConversationPause: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: AI_PAUSE_CONVERSATION_TOKEN_PATH,
      summary: "Set conversation AI pause",
      description: `Pauses the AI on one conversation, indefinitely or until an instant you give as \`durationMinutes\`, \`pausedUntil\` or \`untilEndOfDay\` (23:59:59 in the workspace timezone). It leaves \`botEnabled\`/\`botResumeAt\` alone and does not hand the conversation to a human. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
    })
    .input(setConversationAiPauseRequest)
    .output(aiPauseConversationStateResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const at = new Date()
      const pausedUntil = await resolveRequestedPauseEnd({
        workspaceId,
        at,
        mode: input.mode,
        durationMinutes: input.durationMinutes,
        pausedUntil: input.pausedUntil,
        untilEndOfDay: input.untilEndOfDay,
      })
      return aiPauseService.setConversationPause({
        workspaceId,
        conversationId: input.conversationId,
        mode: input.mode,
        pausedUntil,
        pausedByUserId: context.member?.userId ?? null,
        at,
      })
    }),

  resumeConversation: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: AI_PAUSE_CONVERSATION_TOKEN_PATH,
      summary: "Resume AI on conversation",
      description: `Clears the conversation's pause and marks it as explicitly resumed, so the AI answers again even when the channel or workspace default is \`paused\`. It still cannot answer while the workspace kill switch is on or a pause schedule is in force — those only ever pause. Pending drafts of the conversation are skipped with \`ai_resumed\`.`,
      tags: ["AI Pause"],
    })
    .input(conversationAiPauseIdParam)
    .output(aiPauseConversationStateResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) =>
      aiPauseService.resumeConversation({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        pausedByUserId: context.member?.userId ?? null,
      }),
    ),

  listConversationStates: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: AI_PAUSE_STATES_TOKEN_PATH,
      summary: "List conversation AI pause states",
      description: `Resolves up to 100 conversations in one call, for an inbox page. The answer keeps the requested id order; an id that is not a conversation of this workspace comes back unpaused with \`source: null\`. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
      spec: mcpSpec({ readOnlyHint: true }),
    })
    .input(listConversationAiPauseRequest)
    .output(listConversationAiPauseResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const states = await aiPauseService.resolveMany({
        workspaceId: context.workspace.id,
        conversationIds: input.conversationIds,
      })
      return {
        data: states.map((state, index) => ({
          ...state,
          conversationId: input.conversationIds[index] ?? "",
        })),
      }
    }),

  getChannelSettings: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/inboxes/{inboxId}/ai-pause",
      summary: "Get channel AI pause settings",
      description: `Returns one channel's effective AI pause settings, whether they come from the channel's own row or are inherited, and which fields the channel overrides. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
    })
    .input(aiPauseInboxIdParam)
    .output(aiPauseChannelSettingsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      aiPauseService.getChannelSettings({
        workspaceId: context.workspace.id,
        inboxId: input.inboxId,
      }),
    ),

  setChannelSettings: settingsTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/inboxes/{inboxId}/ai-pause",
      summary: "Set channel AI pause settings",
      description: `Changes only the channel fields you send and keeps the rest. An explicit \`null\` clears that field back to the workspace value, so \`{"defaultMode": null}\` makes the channel inherit again. A \`workingHoursId\` from another workspace is not found; an overnight shift (end at or before start) is rejected as invalid input.`,
      tags: ["AI Pause"],
    })
    .input(setAiPauseChannelSettingsRequest)
    .output(aiPauseChannelSettingsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) => {
      const { inboxId, ...changes } = input
      return aiPauseService.saveChannelSettings({
        workspaceId: context.workspace.id,
        inboxId,
        ...changes,
      })
    }),

  clearChannelSettings: settingsTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/inboxes/{inboxId}/ai-pause",
      summary: "Clear channel AI pause overrides",
      description:
        "Resets every AI pause field of this channel to inherited, so it behaves exactly like the workspace again. A channel that overrides nothing is left as it is (a no-op, no audit row) and the current effective settings are returned.",
      tags: ["AI Pause"],
    })
    .input(aiPauseInboxIdParam)
    .output(aiPauseChannelSettingsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) =>
      aiPauseService.clearChannelSettings({
        workspaceId: context.workspace.id,
        inboxId: input.inboxId,
      }),
    ),

  getWorkspaceSettings: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-pause/workspace-settings",
      summary: "Get workspace AI pause settings",
      description: `Returns the workspace-wide AI pause settings with the built-in defaults filled in, and whether anyone configured them yet. Channels inherit these values until they override a field. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
    })
    .output(workspaceAiPauseSettingsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) =>
      aiPauseService.getWorkspaceSettings(context.workspace.id),
    ),

  setWorkspaceSettings: settingsTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ai-pause/workspace-settings",
      summary: "Set workspace AI pause settings",
      description:
        "Replaces the workspace-wide AI pause settings (all five fields). This never touches the kill switch, which has its own routes. A `workingHoursId` from another workspace is not found; an overnight shift (end at or before start) is rejected as invalid input, because a shift that crosses midnight is out of scope.",
      tags: ["AI Pause"],
    })
    .input(setWorkspaceAiPauseSettingsRequest)
    .output(workspaceAiPauseSettingsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const settings = await aiPauseService.saveWorkspaceSettings({
        workspaceId,
        ...input,
      })
      return { settings, isConfigured: true }
    }),

  getKillSwitch: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-pause/kill-switch",
      summary: "Get AI pause kill switch",
      description:
        "Returns the workspace kill switch: whether every AI agent of the workspace is stopped, who turned it on, when, and the reason they gave. Off with null details when nobody ever switched it on.",
      tags: ["AI Pause"],
    })
    .output(aiPauseKillSwitchResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) =>
      aiPauseService.getKillSwitch(context.workspace.id),
    ),

  enableKillSwitch: settingsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-pause/kill-switch/enable",
      summary: "Enable AI pause kill switch",
      description: `Stops every AI agent of the workspace for every conversation and channel, overriding all other settings until it is disabled again. Records who turned it on and the optional reason, and writes an audit entry. Calling it while it is already on changes nothing. ${AI_PAUSE_SEMANTICS}`,
      tags: ["AI Pause"],
    })
    .input(enableAiPauseKillSwitchRequest)
    .output(aiPauseKillSwitchResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) =>
      aiPauseService.enableKillSwitch({
        workspaceId: context.workspace.id,
        enabledByUserId: context.member?.userId ?? context.user?.id ?? null,
        reason: input.reason ?? null,
      }),
    ),

  disableKillSwitch: settingsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-pause/kill-switch/disable",
      summary: "Disable AI pause kill switch",
      description:
        "Lets the workspace's AI agents reply again and clears the actor, instant and reason of the switch. Calling it while the switch is already off changes nothing. Audit entry on the transition only.",
      tags: ["AI Pause"],
    })
    .output(aiPauseKillSwitchResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context }) =>
      aiPauseService.disableKillSwitch({
        workspaceId: context.workspace.id,
      }),
    ),

  listDrafts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-drafts",
      summary: "List pending AI drafts",
      description:
        "Lists the drafts the AI produced for one conversation while it was not allowed to reply, newest first. Drafts stay after they are resolved for style learning, so this only ever returns `pending` ones; use `aiPause.markDraft` to resolve one.",
      tags: ["AI Pause"],
    })
    .input(listAiDraftsRequest)
    .output(listAiDraftsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      data: (
        await aiDraftService.listPending({
          workspaceId: context.workspace.id,
          conversationId: input.conversationId,
          limit: input.limit,
        })
      ).map(toAiDraftResource),
    })),

  getLatestDraft: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-drafts/latest",
      summary: "Get latest pending AI draft",
      description:
        "Returns the newest pending draft of one conversation, or null when it has none. It is the same row `aiPause.listDrafts` returns first, so prefer that call when you also need the history.",
      tags: ["AI Pause"],
    })
    .input(listAiDraftsRequest.omit({ limit: true }))
    .output(latestAiDraftResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const draft = await aiDraftService.findLatestPending({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
      })
      return { draft: draft ? toAiDraftResource(draft) : null }
    }),

  listDraftQueue: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-drafts/queue",
      summary: "List workspace AI draft queue",
      description:
        "Lists AI drafts across the workspace, optionally filtered by status and inboxId.",
      tags: ["AI Pause"],
    })
    .input(listAiDraftQueueRequest)
    .output(listAiDraftQueueResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      data: (
        await aiDraftService.listByWorkspace({
          workspaceId: context.workspace.id,
          status: input.status,
          inboxId: input.inboxId,
          limit: input.limit,
          offset: input.offset,
        })
      ).map((row) => ({
        draft: toAiDraftResource(row.draft),
        conversationId: row.conversationId,
        contactInboxId: row.contactInboxId,
        inboxId: row.inboxId,
      })),
    })),

  markDraft: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ai-drafts/{draftId}",
      summary: "Mark AI draft used, edited or skipped",
      description:
        "Moves one pending draft to its final status: `used` (sent unchanged), `edited` (sent after a human changed the text) or `skipped` (never sent, with the reason). A draft that is already resolved cannot be changed again and answers not-found.",
      tags: ["AI Pause"],
    })
    .input(markAiDraftRequest)
    .output(aiDraftSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const row = await aiDraftService.mark({
        workspaceId: context.workspace.id,
        draftId: input.draftId,
        status: input.status,
        sentMessageId: input.sentMessageId ?? null,
        skipReason: input.skipReason ?? null,
      })
      return toAiDraftResource(row)
    }),

  generateDraft: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-drafts/generate",
      summary: "Generate AI reply draft",
      description:
        "Enqueues a background job to compose a pending AI draft for the conversation without sending anything to the channel. Uses a short per-conversation cooldown to avoid duplicate token spend; poll `aiPause.getLatestDraft` to read the result.",
      tags: ["AI Pause"],
    })
    .input(generateAiDraftRequest)
    .output(generateAiDraftResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) =>
      aiDraftService.requestDraftGeneration({
        workspaceId: context.workspace.id,
        conversationId: input.conversationId,
        triggerMessageId: input.triggerMessageId,
      }),
    ),
}

/** Resolves the end instant a `timed` pause requested, refusing a past one. */
async function resolveRequestedPauseEnd(input: {
  workspaceId: string
  at: Date
  mode: "indefinite" | "timed"
  durationMinutes?: number
  pausedUntil?: Date
  untilEndOfDay?: boolean
}): Promise<Date | null> {
  if (input.mode === "indefinite") {
    return null
  }
  if (input.untilEndOfDay) {
    const endOfDay = await aiPauseService.endOfDayInWorkspace({
      workspaceId: input.workspaceId,
      at: input.at,
    })
    return endOfDay
  }
  if (input.pausedUntil) {
    if (input.pausedUntil.getTime() <= input.at.getTime()) {
      throw validationException(
        "pausedUntil",
        "The pause must end in the future",
      )
    }
    return input.pausedUntil
  }
  return resolvePauseUntil({
    from: input.at,
    durationMinutes: Math.min(
      input.durationMinutes ?? AI_PAUSE_MAX_MINUTES,
      AI_PAUSE_MAX_MINUTES,
    ),
  })
}
