"use client"

import type { WorkspaceMemberPermissionsInput } from "@inboxos.io/database/partials"
import { useEffect } from "react"
import { type UseFormReturn, useWatch } from "react-hook-form"

type CouplingResult = {
  isSuperAdmin: boolean
  contactsEnabled: boolean
}

/**
 * Generic over any form whose values carry a `permissions` field of this
 * shape — the invite/update workspace-member forms and the admin console's
 * create-workspace-for-an-owner form all share it.
 */
export function useWorkspaceMemberPermissionsCoupling<
  TFieldValues extends { permissions: WorkspaceMemberPermissionsInput },
>(form: UseFormReturn<TFieldValues>): CouplingResult {
  // SAFETY: one cast at the boundary instead of ten `as never`s below. The
  // generic public signature stays open to any `TFieldValues` extending the
  // `permissions` shape; the only fields this hook touches are
  // `permissions.*`, which every such form carries by construction, so the
  // narrower view restores typed `setValue`/`useWatch` names without lying
  // about the shape.
  const permissionForm = form as unknown as UseFormReturn<{
    permissions: WorkspaceMemberPermissionsInput
  }>
  const { setValue } = permissionForm
  const isSuperAdmin = useWatch({
    control: permissionForm.control,
    name: "permissions.superAdmin",
  })
  const contactsEnabled = useWatch({
    control: permissionForm.control,
    name: "permissions.contacts",
  })
  const masterAgentManage = useWatch({
    control: permissionForm.control,
    name: "permissions.masterAgentManage",
  })

  useEffect(() => {
    if (isSuperAdmin) {
      setValue("permissions.analytics", true)
      setValue("permissions.flows", true)
      setValue("permissions.contacts", true)
      setValue("permissions.onlyAssignedContacts", true)
      setValue("permissions.emailAndPhone", true)
      setValue("permissions.broadcast", true)
      setValue("permissions.ecommerce", true)
      setValue("permissions.masterAgentUse", true)
      setValue("permissions.masterAgentManage", true)
    }
  }, [isSuperAdmin, setValue])

  // Managing the Master Agent implies using it; the two switches can never
  // disagree about whether the member sees the launcher.
  useEffect(() => {
    if (masterAgentManage) {
      setValue("permissions.masterAgentUse", true)
    }
  }, [masterAgentManage, setValue])

  useEffect(() => {
    if (contactsEnabled && !isSuperAdmin) {
      setValue("permissions.onlyAssignedContacts", false)
    }
  }, [contactsEnabled, isSuperAdmin, setValue])

  return { isSuperAdmin, contactsEnabled }
}
