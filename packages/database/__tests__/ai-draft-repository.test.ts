import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { aiDraftRepository } from "../src/repositories/ai-draft/repository"
import { aiDraftModel } from "../src/schema"

const dialect = new PgDialect()
const SCOPE = { workspaceId: "ws-1", conversationId: "conv-1" }
const DRAFT = {
  ...SCOPE,
  triggerMessageId: "msg-1",
  content: "Here is what I found",
  reason: "ai_paused" as const,
}

const buildUpsertTx = (returned: unknown[]) => {
  const returning = vi.fn().mockResolvedValue(returned)
  const onConflictDoUpdate = vi.fn().mockReturnValue({ returning })
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate })
  const insert = vi.fn().mockReturnValue({ values })
  return {
    tx: { insert } as unknown as DatabaseClient,
    insert,
    values,
    onConflictDoUpdate,
  }
}

const buildUpdateTx = (returned: unknown[]) => {
  const returning = vi.fn().mockResolvedValue(returned)
  const where = vi.fn().mockReturnValue({ returning })
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  return {
    tx: { update } as unknown as DatabaseClient,
    update,
    set,
    where,
    returning,
  }
}

describe("aiDraftRepository.upsert", () => {
  test("writes every column explicitly and conflicts on the turn's unique key", async () => {
    const row = { id: "draft-1", ...DRAFT }
    const { tx, insert, values, onConflictDoUpdate } = buildUpsertTx([row])

    await expect(aiDraftRepository.upsert(DRAFT, tx)).resolves.toBe(row)

    expect(insert).toHaveBeenCalledWith(aiDraftModel)
    // No column is left to a database default.
    expect(values).toHaveBeenCalledWith({
      ...DRAFT,
      aiAgentId: null,
      status: "pending",
      skipReason: null,
      sentMessageId: null,
      resolvedAt: null,
    })
    // A worker retry updates the row of the same customer turn, keyed by
    // (workspaceId, conversationId, triggerMessageId), never inserting a second.
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: [
          aiDraftModel.workspaceId,
          aiDraftModel.conversationId,
          aiDraftModel.triggerMessageId,
        ],
        set: {
          content: DRAFT.content,
          reason: DRAFT.reason,
          aiAgentId: null,
        },
      }),
    )
    expect(insert).toHaveBeenCalledTimes(1)
  })

  test("a retry never rewrites a draft that already left pending", async () => {
    const { tx, onConflictDoUpdate } = buildUpsertTx([])

    await expect(aiDraftRepository.upsert(DRAFT, tx)).resolves.toBeNull()

    // `setWhere: status = 'pending'` keeps used/edited/skipped drafts intact;
    // the retry then returns no row.
    const config = onConflictDoUpdate.mock.calls[0]?.[0] as {
      setWhere: Parameters<typeof dialect.sqlToQuery>[0]
    }
    const query = dialect.sqlToQuery(config.setWhere)
    expect(query.sql).toContain('"status" = $1')
    expect(query.params).toEqual(["pending"])
  })
})

describe("aiDraftRepository.markStatus", () => {
  test("refuses a skipped draft without a reason", async () => {
    const { tx } = buildUpdateTx([])

    await expect(
      aiDraftRepository.markStatus(
        { workspaceId: "ws-1", draftId: "draft-1", status: "skipped" },
        tx,
      ),
    ).rejects.toThrow("skip reason")
  })

  test("refuses a skip reason on a sent draft", async () => {
    const { tx } = buildUpdateTx([])

    await expect(
      aiDraftRepository.markStatus(
        {
          workspaceId: "ws-1",
          draftId: "draft-1",
          status: "used",
          skipReason: "dismissed",
        },
        tx,
      ),
    ).rejects.toThrow("Only a skipped AI draft")
  })

  test("moves a pending draft to `used` with its sent message and a resolve instant", async () => {
    const resolvedAt = new Date("2026-12-08T10:00:00.000Z")
    const row = { id: "draft-1", status: "used", sentMessageId: "msg-9" }
    const { tx, set } = buildUpdateTx([row])

    await expect(
      aiDraftRepository.markStatus(
        {
          workspaceId: "ws-1",
          draftId: "draft-1",
          status: "used",
          sentMessageId: "msg-9",
          resolvedAt,
        },
        tx,
      ),
    ).resolves.toBe(row)

    expect(set).toHaveBeenCalledWith({
      status: "used",
      skipReason: null,
      sentMessageId: "msg-9",
      resolvedAt,
    })
  })
})

describe("aiDraftRepository.markPendingSkipped", () => {
  test("counts the pending drafts it skipped", async () => {
    const { tx } = buildUpdateTx([{ id: "draft-1" }, { id: "draft-2" }])

    await expect(
      aiDraftRepository.markPendingSkipped(
        { ...SCOPE, skipReason: "staff_replied" },
        tx,
      ),
    ).resolves.toBe(2)
  })
})

describe("aiDraftRepository.markPendingSkippedExcept", () => {
  test("skips only turns older than the trigger being recorded", async () => {
    const { tx, where } = buildUpdateTx([{ id: "draft-1" }])

    await expect(
      aiDraftRepository.markPendingSkippedExcept(
        {
          ...SCOPE,
          exceptTriggerMessageId: "2000",
          skipReason: "new_customer_message",
        },
        tx,
      ),
    ).resolves.toBe(1)

    const query = dialect.sqlToQuery(
      where.mock.calls[0]?.[0] as Parameters<typeof dialect.sqlToQuery>[0],
    )
    expect(query.sql).toContain('"triggerMessageId" < $')
    expect(query.sql).not.toContain('"triggerMessageId" <> $')
  })
})

describe("aiDraftRepository.hasNewerThan", () => {
  test("counts a newer draft row even after it left pending", async () => {
    const limit = vi.fn().mockResolvedValue([{ id: "draft-newer" }])
    const where = vi.fn().mockReturnValue({ limit })
    const from = vi.fn().mockReturnValue({ where })
    const select = vi.fn().mockReturnValue({ from })
    const tx = { select } as unknown as DatabaseClient

    await expect(
      aiDraftRepository.hasNewerThan(
        { ...SCOPE, triggerMessageId: "1000" },
        tx,
      ),
    ).resolves.toBe(true)

    const query = dialect.sqlToQuery(
      where.mock.calls[0]?.[0] as Parameters<typeof dialect.sqlToQuery>[0],
    )
    expect(query.sql).toContain('"triggerMessageId" > $')
    expect(query.sql).not.toContain('"status"')
  })
})
