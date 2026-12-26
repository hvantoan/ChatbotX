import { aiDraftService, aiStyleService } from "@inboxos.io/business"
import {
  getHeavyJobOptions,
  HeavyJobAction,
  heavyQueue,
} from "@inboxos.io/worker-config"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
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

const settingsTokenAuthAPI = workspaceTokenAuthAPIForScope("settings")

export const aiStylePublicRouter = {
  listProfiles: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-style/profiles",
      summary: "List AI style profiles",
      description:
        "Lists L1/L2 style profile versions for a workspace or specific inbox.",
      tags: ["AI Style"],
    })
    .input(listAiStyleProfilesRequest)
    .output(listAiStyleProfilesResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      data: (
        await aiStyleService.listProfiles({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
          includeAllScopes: input.includeAllScopes,
          limit: input.limit,
        })
      ).map(toAiStyleProfileResource),
    })),

  triggerScan: settingsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-style/scan",
      summary: "Scan inbox history for AI style learning",
      description:
        "Enqueues a background scan on the heavy queue to analyze verified human replies (senderType=user and senderId IS NOT NULL), mask PII, distill L1/L2 rules into a draft profile, and upsert L2 vector memories.",
      tags: ["AI Style"],
      spec: mcpSpec({ hitlPolicy: "confirm_diff" }),
    })
    .input(triggerAiStyleScanRequest)
    .output(triggerAiStyleScanResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await aiStyleService.assertInboxBelongsToWorkspace({
        workspaceId: context.workspace.id,
        inboxId: input.inboxId,
      })
      const scanRunId = crypto.randomUUID()
      const jobId = `ai-style-scan-${context.workspace.id}-${input.inboxId}-${scanRunId}`
      await heavyQueue.add(
        HeavyJobAction.aiStyleScanHistory,
        {
          type: HeavyJobAction.aiStyleScanHistory,
          data: {
            workspaceId: context.workspace.id,
            inboxId: input.inboxId,
            rangeDays: input.rangeDays,
            senderIds: input.senderIds,
            scanRunId,
            requestedByUserId: context.member?.userId ?? null,
          },
        },
        {
          ...getHeavyJobOptions(HeavyJobAction.aiStyleScanHistory),
          jobId,
        },
      )
      return { queued: true, scanRunId, jobId }
    }),

  updateRules: settingsTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ai-style/profiles/{profileId}",
      summary: "Update AI style L2 rules",
      description:
        "Creates a new version of the style profile with updated L2 rules. By default activates the new version immediately.",
      tags: ["AI Style"],
    })
    .input(updateAiStyleProfileRulesRequest)
    .output(aiStyleProfileResourceSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const created = await aiStyleService.updateRulesAsNewVersion({
        workspaceId: context.workspace.id,
        profileId: input.profileId,
        rules: input.rules,
        activate: input.activate,
        createdById: context.member?.userId ?? null,
      })
      return toAiStyleProfileResource(created)
    }),

  activateProfile: settingsTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ai-style/profiles/{profileId}/activate",
      summary: "Activate AI style profile version",
      description:
        "Activates the selected style profile version and archives the previous active version for the same scope.",
      tags: ["AI Style"],
    })
    .input(activateAiStyleProfileRequest)
    .output(aiStyleProfileResourceSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const activated = await aiStyleService.activateProfile({
        workspaceId: context.workspace.id,
        profileId: input.profileId,
      })
      return toAiStyleProfileResource(activated)
    }),

  listMemories: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-style/memories",
      summary: "List AI style L2 memory entries",
      description:
        "Lists PII-masked L2 vector memory pairs with source, confidence, hit count, and embedding provenance.",
      tags: ["AI Style"],
    })
    .input(listAiStyleMemoriesRequest)
    .output(listAiStyleMemoriesResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      data: (
        await aiStyleService.listMemories({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
          source: input.source,
          status: input.status,
          limit: input.limit,
          offset: input.offset,
        })
      ).map(toAiMemoryEntryResource),
    })),

  deleteMemory: settingsTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ai-style/memories/{memoryId}",
      summary: "Delete AI style L2 memory entry",
      description:
        "Deletes a memory entry from the workspace so low-quality or outdated phrasing is no longer retrieved.",
      tags: ["AI Style"],
    })
    .input(deleteAiStyleMemoryRequest)
    .output(deleteAiStyleMemoryResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await aiStyleService.deleteMemory({
        workspaceId: context.workspace.id,
        id: input.memoryId,
      })
      return { deleted: true }
    }),

  getStats: settingsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-style/stats",
      summary: "Get AI style approval rate stats",
      description:
        "Returns draft approval rate (`used / (used + edited)`), counts by status, and active L2 memory count.",
      tags: ["AI Style"],
    })
    .input(getAiStyleStatsRequest)
    .output(getAiStyleStatsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      if (input.inboxId) {
        await aiStyleService.assertInboxBelongsToWorkspace({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
        })
      }
      const [stats, activeMemories] = await Promise.all([
        aiDraftService.getApprovalStats({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
          rangeDays: input.rangeDays,
        }),
        aiStyleService.countActiveMemories({
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
        }),
      ])
      return { ...stats, activeMemories }
    }),
}
