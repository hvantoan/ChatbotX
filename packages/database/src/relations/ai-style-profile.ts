import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const aiStyleProfileRelations = defineRelationsPart(schema, (r) => ({
  aiStyleProfileModel: {
    workspace: r.one.workspaceModel({
      from: r.aiStyleProfileModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.aiStyleProfileModel.inboxId,
      to: r.inboxModel.id,
    }),
    createdBy: r.one.userModel({
      from: r.aiStyleProfileModel.createdById,
      to: r.userModel.id,
    }),
  },
}))
