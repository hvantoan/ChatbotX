"use server"

import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  requireAiProvidersManageAccess,
  testProviderConnectionForCaller,
} from "../lib/access"
import { testAiProviderConnectionRequest } from "../schema/public"

export const testAiProviderConnectionAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(testAiProviderConnectionRequest)
  .action(async (props) => {
    const [workspaceId] = props.bindArgsParsedInputs
    requireAiProvidersManageAccess(props.ctx.workspaceMemberPermissions)
    return await testProviderConnectionForCaller({
      workspaceId,
      provider: props.parsedInput.provider,
      integrationId: props.parsedInput.integrationId,
    })
  })
