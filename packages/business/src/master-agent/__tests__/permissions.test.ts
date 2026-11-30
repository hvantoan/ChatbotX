import { workspaceMemberPermissionsSchema } from "@inboxos.io/database/partials"
import { describe, expect, test } from "vitest"
import { normalizeMasterAgentPermissions } from "../permissions"

describe("normalizeMasterAgentPermissions", () => {
  test("a stored row without the new keys fails closed", () => {
    // Exactly what a member invited before this feature carries.
    const parsed = workspaceMemberPermissionsSchema.parse({
      superAdmin: false,
      analytics: true,
      flows: true,
      contacts: true,
      onlyAssignedContacts: false,
      emailAndPhone: true,
      broadcast: true,
      ecommerce: false,
    })

    expect(parsed.masterAgentUse).toBe(false)
    expect(parsed.masterAgentManage).toBe(false)
    expect(normalizeMasterAgentPermissions(parsed)).toEqual({
      use: false,
      manage: false,
    })
  })

  test("superAdmin implies both levels", () => {
    expect(normalizeMasterAgentPermissions({ superAdmin: true })).toEqual({
      use: true,
      manage: true,
    })
  })

  test("manage implies use", () => {
    expect(
      normalizeMasterAgentPermissions({
        superAdmin: false,
        masterAgentUse: false,
        masterAgentManage: true,
      }),
    ).toEqual({ use: true, manage: true })
  })

  test("use alone does not grant manage", () => {
    expect(
      normalizeMasterAgentPermissions({
        masterAgentUse: true,
        masterAgentManage: false,
      }),
    ).toEqual({ use: true, manage: false })
  })

  test("a missing permission object is no access", () => {
    expect(normalizeMasterAgentPermissions(null)).toEqual({
      use: false,
      manage: false,
    })
  })
})
