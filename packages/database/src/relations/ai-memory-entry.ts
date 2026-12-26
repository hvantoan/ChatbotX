import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const aiMemoryEntryRelations = defineRelationsPart(schema, (r) => ({
  aiMemoryEntryModel: {
    workspace: r.one.workspaceModel({
      from: r.aiMemoryEntryModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.aiMemoryEntryModel.inboxId,
      to: r.inboxModel.id,
    }),
  },
}))
