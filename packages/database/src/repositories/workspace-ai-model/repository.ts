import { and, type DatabaseClient, db, eq, isNull, sql } from "../../client"
import type {
  WorkspaceAiModelCapabilities,
  WorkspaceAiModelProvider,
} from "../../partials/ai"
import { workspaceAiModelModel } from "../../schema"
import type { WorkspaceAiModelModel } from "../../types"

export type ListWorkspaceAiModelsInput = {
  workspaceId: string
  provider?: WorkspaceAiModelProvider
  integrationId?: string | null
  enabledOnly?: boolean
}

export type ImportWorkspaceAiModelItem = {
  modelId: string
  label: string
  capabilities?: WorkspaceAiModelCapabilities
}

export type UpsertImportedBatchInput = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
  models: ImportWorkspaceAiModelItem[]
}

export type UpsertCustomWorkspaceAiModelInput = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
  modelId: string
  label: string
  capabilities: WorkspaceAiModelCapabilities
  enabled?: boolean
}

export type SetWorkspaceAiModelEnabledInput = {
  workspaceId: string
  id: string
  enabled: boolean
}

export type RemoveWorkspaceAiModelInput = {
  workspaceId: string
  id: string
}

export type RemoveWorkspaceAiModelsByProviderInput = {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
}

function buildProviderScopeConditions(input: {
  workspaceId: string
  provider: WorkspaceAiModelProvider
  integrationId?: string | null
}) {
  const conditions = [
    eq(workspaceAiModelModel.workspaceId, input.workspaceId),
    eq(workspaceAiModelModel.provider, input.provider),
  ]
  if (input.integrationId === undefined) {
    return conditions
  }
  if (input.integrationId === null) {
    conditions.push(isNull(workspaceAiModelModel.integrationId))
  } else {
    conditions.push(
      eq(workspaceAiModelModel.integrationId, input.integrationId),
    )
  }
  return conditions
}

class WorkspaceAiModelRepository {
  async findById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel | null> {
    const [row] = await tx
      .select()
      .from(workspaceAiModelModel)
      .where(
        and(
          eq(workspaceAiModelModel.id, input.id),
          eq(workspaceAiModelModel.workspaceId, input.workspaceId),
        ),
      )
    return row ?? null
  }

  async listByWorkspace(
    input: ListWorkspaceAiModelsInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel[]> {
    const conditions = [
      eq(workspaceAiModelModel.workspaceId, input.workspaceId),
    ]
    if (input.provider) {
      conditions.push(eq(workspaceAiModelModel.provider, input.provider))
    }
    if (input.integrationId !== undefined) {
      conditions.push(
        input.integrationId === null
          ? isNull(workspaceAiModelModel.integrationId)
          : eq(workspaceAiModelModel.integrationId, input.integrationId),
      )
    }
    if (input.enabledOnly) {
      conditions.push(eq(workspaceAiModelModel.enabled, true))
    }

    return await tx
      .select()
      .from(workspaceAiModelModel)
      .where(and(...conditions))
      .orderBy(
        sql`${workspaceAiModelModel.provider} ASC`,
        sql`${workspaceAiModelModel.label} ASC`,
      )
  }

  async upsertImportedBatch(
    input: UpsertImportedBatchInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel[]> {
    if (input.models.length === 0) {
      return []
    }
    const normalizedIntegrationId = input.integrationId ?? null
    const scopeConditions = buildProviderScopeConditions({
      workspaceId: input.workspaceId,
      provider: input.provider,
      integrationId: normalizedIntegrationId,
    })

    const existingRows = await tx
      .select()
      .from(workspaceAiModelModel)
      .where(and(...scopeConditions))
    const existingByModelId = new Map(
      existingRows.map((row) => [row.modelId, row]),
    )

    const results: WorkspaceAiModelModel[] = []
    for (const model of input.models) {
      const existing = existingByModelId.get(model.modelId)
      if (existing) {
        const nextCapabilities =
          existing.source === "custom"
            ? existing.capabilities
            : (model.capabilities ?? existing.capabilities)
        const [updated] = await tx
          .update(workspaceAiModelModel)
          .set({
            label: model.label,
            capabilities: nextCapabilities,
          })
          .where(
            and(
              eq(workspaceAiModelModel.id, existing.id),
              eq(workspaceAiModelModel.workspaceId, input.workspaceId),
            ),
          )
          .returning()
        if (updated) {
          results.push(updated)
        }
        continue
      }

      const [inserted] = await tx
        .insert(workspaceAiModelModel)
        .values({
          workspaceId: input.workspaceId,
          provider: input.provider,
          integrationId: normalizedIntegrationId,
          modelId: model.modelId,
          label: model.label,
          source: "imported",
          enabled: true,
          capabilities: model.capabilities ?? {},
        })
        .returning()
      if (inserted) {
        results.push(inserted)
        existingByModelId.set(inserted.modelId, inserted)
      }
    }

    return results
  }

  async upsertCustom(
    input: UpsertCustomWorkspaceAiModelInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel> {
    const normalizedIntegrationId = input.integrationId ?? null
    const scopeConditions = buildProviderScopeConditions({
      workspaceId: input.workspaceId,
      provider: input.provider,
      integrationId: normalizedIntegrationId,
    })

    const [existing] = await tx
      .select()
      .from(workspaceAiModelModel)
      .where(
        and(
          ...scopeConditions,
          eq(workspaceAiModelModel.modelId, input.modelId),
        ),
      )

    if (existing) {
      const [updated] = await tx
        .update(workspaceAiModelModel)
        .set({
          label: input.label,
          source: "custom",
          capabilities: input.capabilities,
          enabled: input.enabled ?? existing.enabled,
        })
        .where(
          and(
            eq(workspaceAiModelModel.id, existing.id),
            eq(workspaceAiModelModel.workspaceId, input.workspaceId),
          ),
        )
        .returning()
      return updated
    }

    const [inserted] = await tx
      .insert(workspaceAiModelModel)
      .values({
        workspaceId: input.workspaceId,
        provider: input.provider,
        integrationId: normalizedIntegrationId,
        modelId: input.modelId,
        label: input.label,
        source: "custom",
        enabled: input.enabled ?? true,
        capabilities: input.capabilities,
      })
      .returning()
    return inserted
  }

  async setEnabled(
    input: SetWorkspaceAiModelEnabledInput,
    tx: DatabaseClient = db,
  ): Promise<WorkspaceAiModelModel | null> {
    const [updated] = await tx
      .update(workspaceAiModelModel)
      .set({ enabled: input.enabled })
      .where(
        and(
          eq(workspaceAiModelModel.id, input.id),
          eq(workspaceAiModelModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return updated ?? null
  }

  async remove(
    input: RemoveWorkspaceAiModelInput,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(workspaceAiModelModel)
      .where(
        and(
          eq(workspaceAiModelModel.id, input.id),
          eq(workspaceAiModelModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: workspaceAiModelModel.id })
    return rows.length > 0
  }

  async removeByProvider(
    input: RemoveWorkspaceAiModelsByProviderInput,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const conditions = buildProviderScopeConditions({
      workspaceId: input.workspaceId,
      provider: input.provider,
      integrationId: input.integrationId,
    })
    const rows = await tx
      .delete(workspaceAiModelModel)
      .where(and(...conditions))
      .returning({ id: workspaceAiModelModel.id })
    return rows.length
  }
}

export const workspaceAiModelRepository = new WorkspaceAiModelRepository()
