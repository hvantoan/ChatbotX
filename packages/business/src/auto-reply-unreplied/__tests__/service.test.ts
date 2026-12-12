import { beforeEach, describe, expect, test, vi } from "vitest"

type SqlChunk = { strings: string[]; values: unknown[] }

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  executed: [] as Array<{ strings: string[]; values: unknown[] }>,
}))

// Drizzle's `sql` tag is the only thing this service builds queries with, so
// recording its chunks lets the test read the predicates the query sends
// without a database. Mirrors the SQL assertions in
// `conversation/__tests__/conversation.service.test.ts`.
vi.mock("@inboxos.io/database/client", () => ({
  db: {
    execute: vi.fn((query: SqlChunk) => {
      mocks.executed.push(query)
      return Promise.resolve({ rows: mocks.rows })
    }),
  },
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings: [...strings],
    values,
  }),
}))

vi.mock("@inboxos.io/database/schema", () => ({ messageModel: "Message" }))

vi.mock("@inboxos.io/redis", () => ({
  invalidateCacheByTags: vi.fn(async () => undefined),
}))

vi.mock("../../audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(async () => undefined),
}))

const { autoReplyUnrepliedCursorCondition, autoReplyUnrepliedService } =
  await import("../service")

const NEW_CANDIDATE_INPUT = {
  workspaceId: "ws-1",
  windowStart: new Date("2026-05-01T00:00:00.000Z"),
  olderThan: new Date("2026-05-01T11:58:00.000Z"),
  limit: 50,
}

const isSqlFragment = (value: unknown): value is SqlChunk =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as SqlChunk).strings) &&
  Array.isArray((value as SqlChunk).values)

const fragmentOf = (value: unknown): SqlChunk => {
  if (!isSqlFragment(value)) {
    throw new Error("expected a sql fragment")
  }
  return value
}

/**
 * Flattens a recorded query, following the fragments the service interpolates
 * into the outer template (the keyset condition is one of them, so its text and
 * parameters live one level down). Reads exactly what reaches the executor.
 */
const flattenQuery = (
  fragment: SqlChunk,
): { sqlText: string; values: unknown[] } => {
  const values: unknown[] = []
  let sqlText = fragment.strings.join("?")

  for (const value of fragment.values) {
    if (isSqlFragment(value)) {
      const nested = flattenQuery(value)
      sqlText = `${sqlText} ${nested.sqlText}`
      values.push(...nested.values)
    } else {
      values.push(value)
    }
  }

  return { sqlText, values }
}

const lastQuery = () => {
  const query = mocks.executed.at(-1)
  if (!query) {
    throw new Error("no query was executed")
  }
  return flattenQuery(query)
}

beforeEach(() => {
  mocks.rows = []
  mocks.executed = []
})

describe("autoReplyUnrepliedService.listEnabledWorkspaces", () => {
  test("reads only workspaces that switched the sweep on and are not being deleted", async () => {
    mocks.rows = [{ id: "ws-1", windowHours: 24 }]

    await expect(
      autoReplyUnrepliedService.listEnabledWorkspaces(),
    ).resolves.toEqual([{ id: "ws-1", windowHours: 24 }])

    const { sqlText } = lastQuery()
    expect(sqlText).toContain('"autoReplyUnrepliedEnabled" = true')
    expect(sqlText).toContain('"scheduledDeletionAt" IS NULL')
  })
})

describe("autoReplyUnrepliedService.findCandidates", () => {
  test("selects only a contact message nothing has answered", async () => {
    await autoReplyUnrepliedService.findCandidates(NEW_CANDIDATE_INPUT)

    const { sqlText } = lastQuery()
    // Latest only: nothing newer exists in the same conversation, so an
    // outgoing bot/user/api message after the contact message excludes it.
    expect(sqlText).toContain("NOT EXISTS")
    expect(sqlText).toContain("newer.\"messageType\" <> 'activity'")
    // The candidate itself must be a customer message, in a live conversation.
    expect(sqlText).toContain("m.\"messageType\" = 'incoming'")
    expect(sqlText).toContain("m.\"senderType\" = 'contact'")
    expect(sqlText).toContain('c."archivedAt" IS NULL')
    expect(sqlText).toContain('m."deletedAt" IS NULL')
    // Newest first, on the keyset the index provides.
    expect(sqlText).toContain('ORDER BY m."createdAt" DESC, m."id" DESC')
  })

  test("bounds the scan by the lookback window and the 2-minute floor", async () => {
    await autoReplyUnrepliedService.findCandidates(NEW_CANDIDATE_INPUT)

    const { values } = lastQuery()
    expect(values).toContain(NEW_CANDIDATE_INPUT.workspaceId)
    expect(values).toContain(NEW_CANDIDATE_INPUT.windowStart.toISOString())
    expect(values).toContain(NEW_CANDIDATE_INPUT.olderThan.toISOString())
    expect(values).toContain(NEW_CANDIDATE_INPUT.limit)
  })

  test("the first page has no cursor condition, the next page does", async () => {
    await autoReplyUnrepliedService.findCandidates(NEW_CANDIDATE_INPUT)

    const firstPage = lastQuery()
    expect(firstPage.sqlText).not.toContain('(m."createdAt", m."id") <')
    expect(firstPage.values).not.toContain("message-50")

    await autoReplyUnrepliedService.findCandidates({
      ...NEW_CANDIDATE_INPUT,
      cursor: {
        createdAt: new Date("2026-05-01T10:00:00.000Z"),
        messageId: "message-50",
      },
    })

    const secondPage = lastQuery()
    expect(secondPage.sqlText).toContain('(m."createdAt", m."id") <')
    expect(secondPage.values).toContain("2026-05-01T10:00:00.000Z")
    expect(secondPage.values).toContain("message-50")
  })

  test("pages with the same tuple it orders by, so a shared createdAt cannot skip or repeat a row", async () => {
    await autoReplyUnrepliedService.findCandidates(NEW_CANDIDATE_INPUT)

    // Two messages with the identical `createdAt` are split by `id`: the page
    // edge is (createdAt, id), and the ORDER BY breaks the tie on `id` in the
    // same direction, so the next page resumes strictly after that pair.
    expect(lastQuery().sqlText).toContain(
      'ORDER BY m."createdAt" DESC, m."id" DESC',
    )

    const condition = fragmentOf(
      autoReplyUnrepliedCursorCondition({
        createdAt: new Date("2026-05-01T10:00:00.000Z"),
        messageId: "message-50",
      }),
    )
    expect(condition.strings.join("?")).toContain('(m."createdAt", m."id") <')
    expect(condition.values).toEqual(["2026-05-01T10:00:00.000Z", "message-50"])
  })

  test("maps the row flags the sweep gates on", async () => {
    mocks.rows = [
      {
        messageId: "message-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        createdAt: "2026-05-01T10:00:00.000Z",
        botEnabled: false,
        hasAnswerableContent: true,
      },
    ]

    await expect(
      autoReplyUnrepliedService.findCandidates(NEW_CANDIDATE_INPUT),
    ).resolves.toEqual([
      {
        messageId: "message-1",
        conversationId: "conversation-1",
        contactInboxId: "contact-inbox-1",
        createdAt: new Date("2026-05-01T10:00:00.000Z"),
        botEnabled: false,
        hasAnswerableContent: true,
      },
    ])
  })
})
