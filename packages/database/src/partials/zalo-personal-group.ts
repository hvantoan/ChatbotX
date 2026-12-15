import { z } from "zod"

export const zaloPersonalGroupMembershipStatuses = z.enum([
  "active",
  "left",
  "not_found",
])
export type ZaloPersonalGroupMembershipStatus = z.infer<
  typeof zaloPersonalGroupMembershipStatuses
>

export const zaloPersonalGroupRoles = z.enum(["owner", "admin", "member"])
export type ZaloPersonalGroupRole = z.infer<typeof zaloPersonalGroupRoles>
