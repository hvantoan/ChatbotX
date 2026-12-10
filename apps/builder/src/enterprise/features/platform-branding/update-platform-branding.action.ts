"use server"

import { assertEnterpriseFeatures, tenantService } from "@inboxos.io/business"
import { ROOT_TENANT_ID } from "@inboxos.io/database/schema"
import type { UserModel } from "@inboxos.io/database/types"
import {
  platformAdminActionClient,
  superAdminActionClient,
} from "@/lib/safe-action"
import {
  type UpdatePlatformBrandingSchema,
  updatePlatformBrandingSchema,
} from "./schema"

const toTenantBrandingData = (input: UpdatePlatformBrandingSchema) => {
  const {
    logoLight,
    logoDark,
    favicon,
    policyUrl,
    termsOfServiceUrl,
    ...rest
  } = input
  return {
    ...rest,
    logoLightPath: logoLight.url || null,
    logoDarkPath: logoDark.url || null,
    faviconPath: favicon.url || null,
    policyUrl: policyUrl || null,
    termsOfServiceUrl: termsOfServiceUrl || null,
  }
}

export const updatePlatformBrandingAction = platformAdminActionClient
  .inputSchema(updatePlatformBrandingSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { user: UserModel }
      parsedInput: UpdatePlatformBrandingSchema
    }) => {
      await assertEnterpriseFeatures()
      await tenantService.upsertByOwner(
        ctx.user.id,
        toTenantBrandingData(parsedInput),
      )
    },
  )

export const updateRootPlatformBrandingAction = superAdminActionClient
  .inputSchema(updatePlatformBrandingSchema)
  .action(
    async ({ parsedInput }: { parsedInput: UpdatePlatformBrandingSchema }) => {
      await assertEnterpriseFeatures()
      await tenantService.upsertById(
        ROOT_TENANT_ID,
        toTenantBrandingData(parsedInput),
      )
    },
  )
