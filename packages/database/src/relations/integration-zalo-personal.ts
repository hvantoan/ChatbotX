import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationZaloPersonalRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationZaloPersonalModel: {
      workspace: r.one.workspaceModel({
        from: r.integrationZaloPersonalModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.integrationZaloPersonalModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
    },
    zaloPersonalGroupModel: {
      workspace: r.one.workspaceModel({
        from: r.zaloPersonalGroupModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.zaloPersonalGroupModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
      members: r.many.zaloPersonalGroupMemberModel({
        from: [
          r.zaloPersonalGroupModel.inboxId,
          r.zaloPersonalGroupModel.groupId,
        ],
        to: [
          r.zaloPersonalGroupMemberModel.inboxId,
          r.zaloPersonalGroupMemberModel.groupId,
        ],
      }),
    },
    zaloPersonalGroupMemberModel: {
      workspace: r.one.workspaceModel({
        from: r.zaloPersonalGroupMemberModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.zaloPersonalGroupMemberModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
      group: r.one.zaloPersonalGroupModel({
        from: [
          r.zaloPersonalGroupMemberModel.inboxId,
          r.zaloPersonalGroupMemberModel.groupId,
        ],
        to: [
          r.zaloPersonalGroupModel.inboxId,
          r.zaloPersonalGroupModel.groupId,
        ],
      }),
    },
  }),
)
