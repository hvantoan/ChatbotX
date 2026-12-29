import { botObservabilityService } from "@inboxos.io/business/bot-observability"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  aiAgentLogsListRequestSchema,
  aiAgentLogsOverviewRequestSchema,
  botObservabilityLogsResponseSchema,
  botObservabilityOverviewSchema,
  masterTurnDetailSchema,
  masterTurnIdParamSchema,
} from "../schema/logs"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("automation")

export const aiAgentLogsPublicRouter = {
  overview: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-agents/logs/overview",
      summary: "Get AI bot observability overview",
      description:
        "Returns unified health metrics across Customer AI Agent replies (`AnalyticsBotMessageEvent`), Master Agent turns (`MasterAgentTurnTrace`), and realtime Redis provider health. Technical error rate excludes operational skips (`ai_paused`, `no_ai_agent`, `no_intent_match`, etc.) and recovered Master Agent fallback errors.",
      tags: ["AI Agents"],
      spec: mcpSpec({}),
    })
    .input(aiAgentLogsOverviewRequestSchema)
    .output(botObservabilityOverviewSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) =>
      botObservabilityService.getOverview({
        workspaceId: context.workspace.id,
        window: input.window,
        timezone: input.timezone,
        source: input.source,
        provider: input.provider,
      }),
    ),

  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-agents/logs",
      summary: "List recent AI bot execution logs",
      description:
        "Returns paginated execution logs merged across Customer AI Agent events and Master Agent turn traces within the requested window (`24h`, `7d`, or `30d`). Omits raw prompts, tool arguments, and credentials.",
      tags: ["AI Agents"],
      spec: mcpSpec({}),
    })
    .input(aiAgentLogsListRequestSchema)
    .output(botObservabilityLogsResponseSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) =>
      botObservabilityService.listLogs({
        workspaceId: context.workspace.id,
        window: input.window,
        source: input.source,
        provider: input.provider,
        status: input.status,
        limit: input.limit,
        offset: input.offset,
      }),
    ),

  getMasterTurn: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ai-agents/logs/master-turns/{id}",
      summary: "Get Master Agent turn log detail",
      description:
        "Returns safe metadata (provider, model, latency, errors, tool names, step finish reasons) for one Master Agent turn trace returned by `aiAgents.logs.list`. Omits raw conversation text, tool arguments, and credentials.",
      tags: ["AI Agents"],
      spec: mcpSpec({}),
    })
    .input(masterTurnIdParamSchema)
    .output(masterTurnDetailSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      botObservabilityService.getMasterTurnDetail({
        workspaceId: context.workspace.id,
        id: input.id,
      }),
    ),
}
