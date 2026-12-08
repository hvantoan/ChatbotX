import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const aiPauseSettingsRelations = defineRelationsPart(schema, (r) => ({
  aiPauseSettingsModel: {
    workspace: r.one.workspaceModel({
      from: r.aiPauseSettingsModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.aiPauseSettingsModel.inboxId,
      to: r.inboxModel.id,
    }),
    workingHours: r.one.workingHoursModel({
      from: r.aiPauseSettingsModel.workingHoursId,
      to: r.workingHoursModel.id,
    }),
    killSwitchEnabledByUser: r.one.userModel({
      from: r.aiPauseSettingsModel.killSwitchEnabledByUserId,
      to: r.userModel.id,
    }),
  },
}))
