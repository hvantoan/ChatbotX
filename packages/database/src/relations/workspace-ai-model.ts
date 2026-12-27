import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const workspaceAiModelRelations = defineRelationsPart(schema, (r) => ({
  workspaceAiModelModel: {
    workspace: r.one.workspaceModel({
      from: r.workspaceAiModelModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
}))
