import type {
  AiMemoryEntryModel,
  AiStyleProfileModel,
} from "@inboxos.io/database/types"

export function toAiStyleProfileResource(row: AiStyleProfileModel) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    inboxId: row.inboxId,
    version: row.version,
    status: row.status,
    metrics: row.metrics,
    rules: row.rules,
    sourceStats: row.sourceStats,
    scanRunId: row.scanRunId,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function toAiMemoryEntryResource(
  row: Omit<AiMemoryEntryModel, "embedding">,
) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    inboxId: row.inboxId,
    source: row.source,
    status: row.status,
    sourceRefId: row.sourceRefId,
    tag: row.tag,
    customerText: row.customerText,
    replyBubbles: row.replyBubbles,
    embeddingProvider: row.embeddingProvider,
    embeddingModelId: row.embeddingModelId,
    confidence: row.confidence,
    hitCount: row.hitCount,
    lastVerifiedAt: row.lastVerifiedAt
      ? row.lastVerifiedAt.toISOString()
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}
