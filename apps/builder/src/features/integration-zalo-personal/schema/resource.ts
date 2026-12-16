import { z } from "zod"
import { zaloPersonalGroupReplyConfigSchema } from "./mutation"

export const integrationZaloPersonalResource = z.object({
  id: z.string(),
  name: z.string(),
  zaloUid: z.string(),
  avatar: z.string().nullable(),
  proxyUrl: z.string().nullable(),
  groupReplyConfig: zaloPersonalGroupReplyConfigSchema.nullable(),
  inboxId: z.string(),
  createdAt: z.coerce.date(),
})

export type IntegrationZaloPersonalResource = z.infer<
  typeof integrationZaloPersonalResource
>

export const zaloPersonalSyncedGroupResource = z.object({
  groupId: z.string(),
  name: z.string(),
  avatar: z.string().nullable(),
  totalMember: z.number().int().nonnegative(),
  returnedCount: z.number().int().nonnegative(),
  isTruncated: z.boolean(),
  syncedAt: z.coerce.date().nullable(),
  membershipStatus: z.enum(["active", "left", "not_found"]),
})
export type ZaloPersonalSyncedGroupResource = z.infer<
  typeof zaloPersonalSyncedGroupResource
>

export const zaloPersonalGroupMembersResource = z.object({
  group: z.object({
    groupId: z.string(),
    name: z.string(),
    avatar: z.string().nullable(),
    totalMember: z.number().int().nonnegative(),
    returnedCount: z.number().int().nonnegative(),
    isTruncated: z.boolean(),
    creatorId: z.string().nullable(),
    adminIds: z.array(z.string()),
  }),
  members: z.array(
    z.object({
      uid: z.string(),
      displayName: z.string(),
      zaloName: z.string(),
      avatar: z.string().nullable(),
      role: z.enum(["owner", "admin", "member"]),
    }),
  ),
  syncedAt: z.coerce.date().nullable(),
  isStale: z.boolean(),
  membershipStatus: z.enum(["active", "left", "not_found"]),
  staleReason: z
    .enum(["session_disconnected", "rate_limited", "upstream_error"])
    .optional(),
  refreshCooldownUntil: z.coerce.date().optional(),
  memberBackfillQueued: z.boolean().optional(),
})
export type ZaloPersonalGroupMembersResource = z.infer<
  typeof zaloPersonalGroupMembersResource
>
