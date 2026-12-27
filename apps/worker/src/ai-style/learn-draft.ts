import { learnFromResolvedDraft } from "@inboxos.io/ai/style-learning"
import { withBlockedOwnerGuard } from "@inboxos.io/business"
import type { AIJobStyleLearnDraft } from "@inboxos.io/worker-config"
import { logger } from "../lib/logger"

/**
 * Job học tăng trưởng từ bản nháp `AIDraft` sau khi trợ lý duyệt (`used`) hoặc sửa (`edited`).
 */
export async function handleAiStyleLearnDraft(
  data: AIJobStyleLearnDraft["data"],
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const result = await learnFromResolvedDraft({
      workspaceId: data.workspaceId,
      draftId: data.draftId,
      resolution: data.resolution,
      sentText: data.sentText,
    })
    logger.info(
      {
        workspaceId: data.workspaceId,
        draftId: data.draftId,
        resolution: data.resolution,
        ...result,
      },
      "[ai-style] learn draft finished",
    )
  })
}
