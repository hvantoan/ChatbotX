import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const aiDraftRelations = defineRelationsPart(schema, (r) => ({
  aiDraftModel: {
    workspace: r.one.workspaceModel({
      from: r.aiDraftModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    conversation: r.one.conversationModel({
      from: r.aiDraftModel.conversationId,
      to: r.conversationModel.id,
      optional: false,
    }),
    aiAgent: r.one.aiAgentModel({
      from: r.aiDraftModel.aiAgentId,
      to: r.aiAgentModel.id,
    }),
  },
}))
