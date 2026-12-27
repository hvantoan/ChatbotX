import { aiDraftService, aiStyleService } from "@inboxos.io/business"
import { zodBigintAsString } from "@inboxos.io/utils"
import {
  getHeavyJobOptions,
  HeavyJobAction,
  heavyQueue,
} from "@inboxos.io/worker-config"
import { z } from "zod"
import { assertWorkspaceAdmin } from "@/features/ai-pause/lib/permissions"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  toAiMemoryEntryResource,
  toAiStyleProfileResource,
} from "../lib/to-resource"
import {
  activateAiStyleProfileRequest,
  aiStyleProfileResourceSchema,
  deleteAiStyleMemoryRequest,
  deleteAiStyleMemoryResponse,
  getAiStyleStatsRequest,
  getAiStyleStatsResponse,
  listAiStyleMemoriesRequest,
  listAiStyleMemoriesResponse,
  listAiStyleProfilesRequest,
  listAiStyleProfilesResponse,
  triggerAiStyleScanRequest,
  triggerAiStyleScanResponse,
  updateAiStyleProfileRulesRequest,
} from "../schema/public"

const wsParam = z.object({ workspaceId: zodBigintAsString() })

export const aiStyleAuthenticatedAPI = {
  listProfiles: authorizedAPI
    .input(wsParam.and(listAiStyleProfilesRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAiStyleProfilesResponse)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      return {
        data: (
          await aiStyleService.listProfiles({
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
            includeAllScopes: input.includeAllScopes,
            limit: input.limit,
          })
        ).map(toAiStyleProfileResource),
      }
    }),

  triggerScan: authorizedAPI
    .input(wsParam.and(triggerAiStyleScanRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(triggerAiStyleScanResponse)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      await aiStyleService.assertInboxBelongsToWorkspace({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
      })
      const scanRunId = crypto.randomUUID()
      const jobId = `ai-style-scan-${input.workspaceId}-${input.inboxId}-${scanRunId}`
      await heavyQueue.add(
        HeavyJobAction.aiStyleScanHistory,
        {
          type: HeavyJobAction.aiStyleScanHistory,
          data: {
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
            rangeDays: input.rangeDays,
            senderIds: input.senderIds,
            scanRunId,
            requestedByUserId: context.user.id,
          },
        },
        {
          ...getHeavyJobOptions(HeavyJobAction.aiStyleScanHistory),
          jobId,
        },
      )
      return { queued: true, scanRunId, jobId }
    }),

  updateRules: authorizedAPI
    .input(wsParam.and(updateAiStyleProfileRulesRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiStyleProfileResourceSchema)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      const created = await aiStyleService.updateRulesAsNewVersion({
        workspaceId: input.workspaceId,
        profileId: input.profileId,
        rules: input.rules,
        activate: input.activate,
        createdById: context.user.id,
      })
      return toAiStyleProfileResource(created)
    }),

  activateProfile: authorizedAPI
    .input(wsParam.and(activateAiStyleProfileRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(aiStyleProfileResourceSchema)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      const activated = await aiStyleService.activateProfile({
        workspaceId: input.workspaceId,
        profileId: input.profileId,
      })
      return toAiStyleProfileResource(activated)
    }),

  listMemories: authorizedAPI
    .input(wsParam.and(listAiStyleMemoriesRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listAiStyleMemoriesResponse)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      return {
        data: (
          await aiStyleService.listMemories({
            workspaceId: input.workspaceId,
            inboxId: input.inboxId,
            source: input.source,
            status: input.status,
            limit: input.limit,
            offset: input.offset,
          })
        ).map(toAiMemoryEntryResource),
      }
    }),

  deleteMemory: authorizedAPI
    .input(wsParam.and(deleteAiStyleMemoryRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(deleteAiStyleMemoryResponse)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      await aiStyleService.deleteMemory({
        workspaceId: input.workspaceId,
        id: input.memoryId,
      })
      return { deleted: true }
    }),

  getStats: authorizedAPI
    .input(wsParam.and(getAiStyleStatsRequest))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(getAiStyleStatsResponse)
    .handler(async ({ context, input }) => {
      assertWorkspaceAdmin(context)
      if (input.inboxId) {
        await aiStyleService.assertInboxBelongsToWorkspace({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
        })
      }
      const [stats, activeMemories] = await Promise.all([
        aiDraftService.getApprovalStats({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          rangeDays: input.rangeDays,
        }),
        aiStyleService.countActiveMemories({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
        }),
      ])
      return { ...stats, activeMemories }
    }),
}
