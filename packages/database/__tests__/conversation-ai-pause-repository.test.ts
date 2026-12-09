import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { conversationAiPauseRepository } from "../src/repositories/conversation-ai-pause/repository"

const dialect = new PgDialect()

const buildUpdateTx = (returned: unknown[]) => {
  const returning = vi.fn().mockResolvedValue(returned)
  const where = vi.fn().mockReturnValue({ returning })
  const set = vi.fn().mockReturnValue({ where })
  const update = vi.fn().mockReturnValue({ set })
  return {
    tx: { update } as unknown as DatabaseClient,
    set,
    where,
  }
}

describe("conversationAiPauseRepository.extendStaffReplyPause", () => {
  test("a timed staff pause is guarded against indefinite and later active pauses", async () => {
    const { tx, where } = buildUpdateTx([])
    const pausedUntil = new Date("2026-12-09T10:30:00.000Z")

    await expect(
      conversationAiPauseRepository.extendStaffReplyPause(
        {
          workspaceId: "ws-1",
          conversationId: "conv-1",
          mode: "staff_reply",
          pausedUntil,
        },
        tx,
      ),
    ).resolves.toBeNull()

    const query = dialect.sqlToQuery(
      where.mock.calls[0]?.[0] as Parameters<typeof dialect.sqlToQuery>[0],
    )
    expect(query.sql).toContain('"aiPauseMode" <> $')
    expect(query.sql).toContain('"aiPausedUntil" <= $')
    expect(query.params).toContain("indefinite")
    expect(query.params).toContain(pausedUntil.toISOString())
  })

  test("a zero-minute pause writes indefinite but never overwrites an existing indefinite pause", async () => {
    const row = { id: "conv-1", aiPauseMode: "indefinite" }
    const { tx, set, where } = buildUpdateTx([row])

    await expect(
      conversationAiPauseRepository.extendStaffReplyPause(
        {
          workspaceId: "ws-1",
          conversationId: "conv-1",
          mode: "indefinite",
          pausedUntil: null,
        },
        tx,
      ),
    ).resolves.toBe(row)

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        aiPauseMode: "indefinite",
        aiPausedUntil: null,
      }),
    )
    const query = dialect.sqlToQuery(
      where.mock.calls[0]?.[0] as Parameters<typeof dialect.sqlToQuery>[0],
    )
    expect(query.sql).toContain('"aiPauseMode" <> $')
    expect(query.sql).not.toContain('"aiPausedUntil" <= $')
  })
})
