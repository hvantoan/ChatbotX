import {
  masterAgentService,
  normalizeMasterAgentPermissions,
} from "@inboxos.io/business"

/**
 * What the floating launcher should do for this viewer.
 *
 * - `ready`: the agent answers — show the icon for anybody with `use`, or for a
 *   manager who can set it up.
 * - `setup`: no usable model yet. Only a manager sees the icon; the panel
 *   explains where to configure it, so a plain member never opens a dead chat.
 * - `hidden`: nothing to show.
 */
export type MasterAgentLauncherState = {
  visible: boolean
  ready: boolean
  canManage: boolean
}

export async function resolveMasterAgentLauncherState(input: {
  workspaceId: string
  permissions: unknown
}): Promise<MasterAgentLauncherState> {
  const { use, manage } = normalizeMasterAgentPermissions(
    input.permissions as never,
  )
  if (!(use || manage)) {
    return { visible: false, ready: false, canManage: false }
  }

  const config = await masterAgentService.getConfigView({
    workspaceId: input.workspaceId,
  })
  const ready = config.enabled && config.effectiveLlmModels.length > 0
  return {
    visible: ready ? use || manage : manage,
    ready,
    canManage: manage,
  }
}
