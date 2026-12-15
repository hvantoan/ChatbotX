import { integrationZaloPersonalService } from "@inboxos.io/business"
import { ORPCError } from "@orpc/server"
import { z } from "zod"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  connectZaloPersonalWithCredentials,
  disconnectZaloPersonalChannel,
  syncZaloPersonalChannel,
  updateZaloPersonalChannel,
} from "../lib/manage-zalo-personal"
import {
  getZaloPersonalGroupMembers,
  listZaloPersonalSyncedGroups,
} from "../lib/zalo-personal-group-members"
import {
  connectZaloPersonalCredentialsSchema,
  updateZaloPersonalSchema,
  zaloPersonalChannelIdRequest,
  zaloPersonalGroupMembersRequest,
} from "../schema/mutation"
import {
  integrationZaloPersonalResource,
  zaloPersonalGroupMembersResource,
  zaloPersonalSyncedGroupResource,
} from "../schema/resource"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("channels")

export const zaloPersonalChannelsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal-channels",
      summary: "List Zalo Personal channels",
      description:
        "Lists connected personal Zalo accounts in this workspace. Credentials are never returned.",
      tags: ["Channels"],
    })
    .output(z.object({ data: z.array(integrationZaloPersonalResource) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await integrationZaloPersonalService.listByWorkspaceId(
        context.workspace.id,
      ),
    })),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal-channels/{id}",
      summary: "Get Zalo Personal channel",
      description:
        "Returns one connected personal Zalo account by id. Credentials are never returned.",
      tags: ["Channels"],
    })
    .input(zaloPersonalChannelIdRequest)
    .output(integrationZaloPersonalResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const row = await integrationZaloPersonalService.findById({
        id: input.id,
        workspaceId: context.workspace.id,
      })
      if (!row) {
        throw new ORPCError("NOT_FOUND")
      }
      return row
    }),

  connect: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal-channels",
      summary: "Connect Zalo Personal channel",
      description:
        "Connects a personal Zalo account using IMEI, cookie JSON, and User-Agent credentials.",
      successStatus: 201,
      tags: ["Channels"],
    })
    .input(connectZaloPersonalCredentialsSchema)
    .output(integrationZaloPersonalResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      let parsedCookie: unknown
      try {
        parsedCookie = JSON.parse(input.cookie)
      } catch {
        throw new ORPCError("BAD_REQUEST", {
          message: "Cookie must be valid JSON",
        })
      }
      return await connectZaloPersonalWithCredentials({
        workspaceId: context.workspace.id,
        name: input.name,
        proxyUrl: input.proxyUrl || null,
        groupReplyConfig: input.groupReplyConfig,
        credentials: {
          imei: input.imei,
          cookie: parsedCookie,
          userAgent: input.userAgent,
        },
      })
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/zalo-personal-channels/{id}",
      summary: "Update Zalo Personal channel",
      description:
        "Updates display name, proxy URL, or group reply filter for a connected personal Zalo account.",
      tags: ["Channels"],
    })
    .input(zaloPersonalChannelIdRequest.merge(updateZaloPersonalSchema))
    .output(integrationZaloPersonalResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const updated = await updateZaloPersonalChannel({
        workspaceId: context.workspace.id,
        id: input.id,
        name: input.name,
        proxyUrl: input.proxyUrl === "" ? null : input.proxyUrl,
        groupReplyConfig: input.groupReplyConfig,
      })
      if (!updated) {
        throw new ORPCError("NOT_FOUND")
      }
      return updated
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/zalo-personal-channels/{id}",
      summary: "Disconnect Zalo Personal channel",
      description:
        "Disconnects a personal Zalo account, stops its gateway listener, and disconnects its inbox.",
      successStatus: 204,
      tags: ["Channels"],
    })
    .input(zaloPersonalChannelIdRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await disconnectZaloPersonalChannel({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),

  sync: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/zalo-personal-channels/{id}/sync",
      summary: "Sync Zalo Personal contacts and conversations",
      description:
        "Adds every friend of a connected personal Zalo account as a contact and every group as a contact + conversation (including friends and groups with no messages yet), stores the groups for the member panel and allowlist, enqueues a background group member backfill (returned before it finishes), then starts a background group message history sync. Existing contacts have their name and avatar refreshed from Zalo, so a repeat Sync repairs stale group names. Returns how many friends and groups were found, how many contacts were created and refreshed for each, and whether the member backfill was queued.",
      tags: ["Channels"],
    })
    .input(zaloPersonalChannelIdRequest)
    .output(
      z.object({
        ok: z.boolean(),
        friends: z.object({
          total: z.number().int().nonnegative(),
          imported: z.number().int().nonnegative(),
          updated: z.number().int().nonnegative(),
        }),
        groups: z.object({
          total: z.number().int().nonnegative(),
          imported: z.number().int().nonnegative(),
          updated: z.number().int().nonnegative(),
        }),
        memberBackfillQueued: z.boolean(),
      }),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const result = await syncZaloPersonalChannel({
        workspaceId: context.workspace.id,
        id: input.id,
      })
      if (!result) {
        throw new ORPCError("NOT_FOUND")
      }
      return result
    }),

  listGroups: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal-channels/{id}/groups",
      summary: "List synced Zalo Personal groups",
      description:
        "Lists the groups synced from a connected personal Zalo account (name, avatar, member counts and snapshot state), for building a group allowlist. Reads stored data only.",
      tags: ["Channels"],
    })
    .input(zaloPersonalChannelIdRequest)
    .output(z.object({ data: z.array(zaloPersonalSyncedGroupResource) }))
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const data = await listZaloPersonalSyncedGroups({
        workspaceId: context.workspace.id,
        integrationId: input.id,
      })
      if (!data) {
        throw new ORPCError("NOT_FOUND")
      }
      return { data }
    }),

  listGroupMembers: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/zalo-personal-channels/{id}/groups/{groupId}/members",
      summary: "List Zalo Personal group members",
      description:
        "Returns a group's stored member snapshot (metadata, members, stale flag and membership status) without calling Zalo when a snapshot exists. Pass refresh=true to fetch a fresh snapshot from Zalo, subject to a per-group cooldown and the account's rate-limit budget; while on cooldown or when the session is disconnected, stored data is still returned with staleReason or refreshCooldownUntil when a snapshot exists.",
      tags: ["Channels"],
    })
    .input(zaloPersonalGroupMembersRequest)
    .output(zaloPersonalGroupMembersResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const result = await getZaloPersonalGroupMembers({
        workspaceId: context.workspace.id,
        integrationId: input.id,
        groupId: input.groupId,
        refresh: input.refresh === true || input.refresh === "true",
      })
      if (!result) {
        throw new ORPCError("NOT_FOUND")
      }
      return result
    }),
}
