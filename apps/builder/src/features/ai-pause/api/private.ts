import {
  aiDraftService,
  aiPauseService,
  conversationMemberScope,
  resolvePauseUntil,
} from "@inboxos.io/business"
import { validationException } from "@inboxos.io/business/errors"
import { AI_PAUSE_MAX_MINUTES } from "@inboxos.io/database/partials"
import { zodBigintAsString } from "@inboxos.io/utils"
import z from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  AI_PAUSE_CONVERSATION_PRIVATE_PATH,
  AI_PAUSE_STATES_PRIVATE_POST_PATH,
} from "../lib/api-paths"
import {
  assertConversationReplyAccess,
  assertInboxReplyAccess,
  assertWorkspaceAdmin,
} from "../lib/permissions"
import { toAiDraftResource } from "../lib/to-resource"
import {
  aiPauseInboxPrivateParam,
  conversationAiPausePrivateParam,
  listConversationAiPausePrivateRequest,
} from "../schema/private"
import {
  aiDraftSchema,
  aiPauseChannelSettingsResponse,
  aiPauseConversationStateResponse,
  aiPauseEffectiveSettingsSchema,
  aiPauseKillSwitchResponse,
  aiPauseStateSchema,
  generateAiDraftRequest,
  generateAiDraftResponse,
  latestAiDraftResponse,
  listAiDraftQueueRequest,
  listAiDraftQueueResponse,
  listAiDraftsResponse,
  markAiDraftRequest,
  setAiPauseChannelSettingsRequest,
  setWorkspaceAiPauseSettingsRequest,
} from "../schema/public"

const adminOnly = z.object({ workspaceId: zodBigintAsString() })

/**
 * The session API behind the inbox and the AI settings screens. Every handler
 * here applies a person's own permissions — the public (workspace-token) API
 * cannot, because an API token belongs to the workspace rather than a member:
 *
 * - pausing/resuming a conversation and working with its drafts needs inbox
 *   access (and, for an assigned-only member, the conversation's own scope);
 * - channel settings, workspace settings and the kill switch are owner-or-admin.
 *
 * Both paths call the same `aiPauseService`/`aiDraftService` method, so the
 * answer an agent gets from the CLI is the answer the inbox shows.
 */
export const aiPauseAuthenticatedAPI = {
  getConversationState: authorizedAPI
    .route({
      method: "GET",
      path: AI_PAUSE_CONVERSATION_PRIVATE_PATH,
      summary: "Get a conversation's AI pause state",
      tags: ["AI Pause"],
    })
    .input(conversationAiPausePrivateParam)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseConversationStateResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      return aiPauseService.getConversationState({
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
      })
    }),

  setConversationPause: authorizedAPI
    .route({
      method: "PUT",
      path: AI_PAUSE_CONVERSATION_PRIVATE_PATH,
      summary: "Pause the AI on a conversation",
      tags: ["AI Pause"],
    })
    .input(
      conversationAiPausePrivateParam.and(
        z.object({
          mode: z.enum(["indefinite", "timed"]),
          durationMinutes: z
            .number()
            .int()
            .positive()
            .max(AI_PAUSE_MAX_MINUTES)
            .optional(),
          pausedUntil: z.coerce.date().optional(),
          untilEndOfDay: z.boolean().optional(),
        }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseConversationStateResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      const at = new Date()
      let pausedUntil: Date | null = null
      if (input.mode === "timed") {
        if (input.untilEndOfDay) {
          pausedUntil = await aiPauseService.endOfDayInWorkspace({
            workspaceId: input.workspaceId,
            at,
          })
        } else if (input.pausedUntil) {
          if (input.pausedUntil.getTime() <= at.getTime()) {
            throw validationException(
              "pausedUntil",
              "The pause must end in the future",
            )
          }
          pausedUntil = input.pausedUntil
        } else {
          pausedUntil = resolvePauseUntil({
            from: at,
            durationMinutes: input.durationMinutes ?? AI_PAUSE_MAX_MINUTES,
          })
        }
      }
      return aiPauseService.setConversationPause({
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        mode: input.mode,
        pausedUntil,
        pausedByUserId: context.user.id,
        at,
      })
    }),

  resumeConversation: authorizedAPI
    .route({
      method: "DELETE",
      path: AI_PAUSE_CONVERSATION_PRIVATE_PATH,
      summary: "Resume the AI on a conversation",
      tags: ["AI Pause"],
    })
    .input(conversationAiPausePrivateParam)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseConversationStateResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      return aiPauseService.resumeConversation({
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        pausedByUserId: context.user.id,
      })
    }),

  listConversationStates: authorizedAPI
    .route({
      method: "POST",
      path: AI_PAUSE_STATES_PRIVATE_POST_PATH,
      summary: "Resolve a page of conversations' AI pause states",
      tags: ["AI Pause"],
    })
    .input(listConversationAiPausePrivateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(aiPauseStateSchema) }))
    .handler(async ({ input, context }) => {
      assertInboxReplyAccess(context)
      const accessScope = await conversationMemberScope.resolve({
        workspaceId: input.workspaceId,
        userId: context.workspaceMember.userId,
        permissions: context.workspaceMember.permissions,
      })
      const states = await aiPauseService.resolveMany({
        workspaceId: input.workspaceId,
        conversationIds: input.conversationIds,
        accessScope,
      })
      return { data: states }
    }),

  getChannelSettings: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/inboxes/{inboxId}/ai-pause",
      summary: "Get a channel's AI pause settings",
      tags: ["AI Pause"],
    })
    .input(aiPauseInboxPrivateParam)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseChannelSettingsResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.getChannelSettings({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
    }),

  setChannelSettings: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/inboxes/{inboxId}/ai-pause",
      summary: "Change a channel's AI pause settings",
      tags: ["AI Pause"],
    })
    .input(
      setAiPauseChannelSettingsRequest.and(
        z.object({ workspaceId: zodBigintAsString() }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseChannelSettingsResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      const { workspaceId, inboxId, ...changes } = input
      return aiPauseService.saveChannelSettings({
        workspaceId,
        inboxId,
        ...changes,
      })
    }),

  clearChannelSettings: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/inboxes/{inboxId}/ai-pause",
      summary: "Clear a channel's AI pause overrides",
      tags: ["AI Pause"],
    })
    .input(aiPauseInboxPrivateParam)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseChannelSettingsResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.clearChannelSettings({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
    }),

  getWorkspaceSettings: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-pause/workspace-settings",
      summary: "Get the workspace's AI pause settings",
      tags: ["AI Pause"],
    })
    .input(adminOnly)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(
      z.object({
        settings: aiPauseEffectiveSettingsSchema,
        isConfigured: z.boolean(),
      }),
    )
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.getWorkspaceSettings(input.workspaceId)
    }),

  setWorkspaceSettings: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ai-pause/workspace-settings",
      summary: "Replace the workspace's AI pause settings",
      tags: ["AI Pause"],
    })
    .input(
      setWorkspaceAiPauseSettingsRequest.and(
        z.object({ workspaceId: zodBigintAsString() }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseEffectiveSettingsSchema)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      const { workspaceId, ...settings } = input
      return aiPauseService.saveWorkspaceSettings({ workspaceId, ...settings })
    }),

  getKillSwitch: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-pause/kill-switch",
      summary: "Get the workspace AI pause kill switch",
      tags: ["AI Pause"],
    })
    .input(adminOnly)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseKillSwitchResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.getKillSwitch(input.workspaceId)
    }),

  enableKillSwitch: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ai-pause/kill-switch/enable",
      summary: "Stop every AI agent of the workspace",
      tags: ["AI Pause"],
    })
    .input(
      z.object({
        workspaceId: zodBigintAsString(),
        reason: z.string().max(500).optional(),
      }),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseKillSwitchResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.enableKillSwitch({
        workspaceId: input.workspaceId,
        enabledByUserId: context.user.id,
        reason: input.reason ?? null,
      })
    }),

  disableKillSwitch: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ai-pause/kill-switch/disable",
      summary: "Let the workspace's AI agents reply again",
      tags: ["AI Pause"],
    })
    .input(adminOnly)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiPauseKillSwitchResponse)
    .handler(({ input, context }) => {
      assertWorkspaceAdmin(context)
      return aiPauseService.disableKillSwitch({
        workspaceId: input.workspaceId,
      })
    }),

  listDrafts: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{conversationId}/ai-drafts",
      summary: "List a conversation's pending AI drafts",
      tags: ["AI Pause"],
    })
    .input(
      conversationAiPausePrivateParam.and(
        z.object({
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAiDraftsResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      return {
        data: (
          await aiDraftService.listPending({
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
            limit: input.limit,
          })
        ).map(toAiDraftResource),
      }
    }),

  getLatestDraft: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{conversationId}/ai-draft",
      summary: "Get a conversation's latest pending AI draft",
      tags: ["AI Pause"],
    })
    .input(conversationAiPausePrivateParam)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(latestAiDraftResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      const draft = await aiDraftService.findLatestPending({
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
      })
      return { draft: draft ? toAiDraftResource(draft) : null }
    }),

  listDraftQueue: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ai-drafts/queue",
      summary: "List AI draft queue across the workspace",
      tags: ["AI Pause"],
    })
    .input(
      listAiDraftQueueRequest.and(
        z.object({ workspaceId: zodBigintAsString() }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAiDraftQueueResponse)
    .handler(async ({ input, context }) => {
      assertInboxReplyAccess(context)
      const accessScope = await conversationMemberScope.resolve({
        workspaceId: input.workspaceId,
        userId: context.workspaceMember.userId,
        permissions: context.workspaceMember.permissions,
      })
      return {
        data: (
          await aiDraftService.listByWorkspace({
            workspaceId: input.workspaceId,
            status: input.status,
            inboxId: input.inboxId,
            limit: input.limit,
            offset: input.offset,
            accessScope,
          })
        ).map((row) => ({
          draft: toAiDraftResource(row.draft),
          conversationId: row.conversationId,
          contactInboxId: row.contactInboxId,
          inboxId: row.inboxId,
        })),
      }
    }),

  markDraft: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/ai-drafts/{draftId}",
      summary: "Resolve a pending AI draft",
      tags: ["AI Pause"],
    })
    .input(
      markAiDraftRequest.and(z.object({ workspaceId: zodBigintAsString() })),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiDraftSchema)
    .handler(async ({ input, context }) => {
      assertInboxReplyAccess(context)
      const accessScope = await conversationMemberScope.resolve({
        workspaceId: input.workspaceId,
        userId: context.workspaceMember.userId,
        permissions: context.workspaceMember.permissions,
      })
      return toAiDraftResource(
        await aiDraftService.mark({
          workspaceId: input.workspaceId,
          draftId: input.draftId,
          status: input.status,
          sentMessageId: input.sentMessageId ?? null,
          skipReason: input.skipReason ?? null,
          accessScope,
        }),
      )
    }),

  generateDraft: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversations/{conversationId}/ai-draft/generate",
      summary: "Generate AI draft for conversation",
      tags: ["AI Pause"],
    })
    .input(
      generateAiDraftRequest.and(
        z.object({ workspaceId: zodBigintAsString() }),
      ),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(generateAiDraftResponse)
    .handler(async ({ input, context }) => {
      await assertConversationReplyAccess(context, input.conversationId)
      const accessScope = await conversationMemberScope.resolve({
        workspaceId: input.workspaceId,
        userId: context.workspaceMember.userId,
        permissions: context.workspaceMember.permissions,
      })
      return aiDraftService.requestDraftGeneration({
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        triggerMessageId: input.triggerMessageId,
        accessScope,
      })
    }),
}
