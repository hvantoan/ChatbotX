import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const masterAgentTurnTraceRelations = defineRelationsPart(
  schema,
  (r) => ({
    masterAgentTurnTraceModel: {
      workspace: r.one.workspaceModel({
        from: r.masterAgentTurnTraceModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      message: r.one.masterAgentMessageModel({
        from: r.masterAgentTurnTraceModel.messageId,
        to: r.masterAgentMessageModel.id,
        optional: false,
      }),
    },
  }),
)
