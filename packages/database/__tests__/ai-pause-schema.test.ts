import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

type SnapshotEntry = {
  columns?: Array<string | { value: string }>
  entityType: string
  isUnique?: boolean
  name: string
  notNull?: boolean
  onDelete?: string
  table?: string
  tableTo?: string
  where?: string | null
}

type Snapshot = { ddl: SnapshotEntry[] }

const MIGRATION_DIRECTORY = /^\d+_/
const CONCURRENTLY_PATTERN = /\bCONCURRENTLY\b/i
const CONVERSATION_ALTER_PATTERN = /ALTER TABLE "Conversation"/g
const drizzleDirectory = join(import.meta.dirname, "../drizzle")
const snapshotPath = join(
  drizzleDirectory,
  readdirSync(drizzleDirectory)
    .filter((entry) => MIGRATION_DIRECTORY.test(entry))
    .sort()
    .at(-1) ?? "",
  "snapshot.json",
)
const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as Snapshot
const schemaMigrationSql = readFileSync(
  join(drizzleDirectory, "20261208065715_ai_pause_schema", "migration.sql"),
  "utf8",
)
const hotIndexMigrationSql = readFileSync(
  join(
    drizzleDirectory,
    "20261208065716_ai_pause_conversation_hot_indexes",
    "migration.sql",
  ),
  "utf8",
)

const ofTable = (entityType: string, table: string) =>
  snapshot.ddl.filter(
    (entry) => entry.entityType === entityType && entry.table === table,
  )
const columns = (entry: SnapshotEntry) =>
  (entry.columns ?? []).map((column) =>
    typeof column === "string" ? column : column.value,
  )
const indexNamed = (table: string, name: string) =>
  ofTable("indexes", table).find((entry) => entry.name === name)

/** The setting columns a channel row may leave NULL to inherit. */
const INHERITABLE_SETTINGS = [
  "staffReplyAutoPauseEnabled",
  "staffReplyAutoPauseMinutes",
  "workingHoursId",
  "scheduleDirection",
  "defaultMode",
]

describe("AIDraft schema", () => {
  test("keys one draft to its customer turn so a retry upserts instead of duplicating", () => {
    const unique = indexNamed(
      "AIDraft",
      "AIDraft_workspaceId_conversationId_triggerMessageId_key",
    )

    expect(unique?.isUnique).toBe(true)
    expect(columns(unique as SnapshotEntry)).toEqual([
      "workspaceId",
      "conversationId",
      "triggerMessageId",
    ])
  })

  test("indexes the conversation's draft lookup and every foreign key", () => {
    expect(
      columns(
        indexNamed(
          "AIDraft",
          "AIDraft_workspaceId_conversationId_status_idx",
        ) as SnapshotEntry,
      ),
    ).toEqual(["workspaceId", "conversationId", "status"])
    // Conversation cascades look children up by `conversationId` alone.
    expect(
      columns(
        indexNamed("AIDraft", "AIDraft_conversationId_idx") as SnapshotEntry,
      ),
    ).toEqual(["conversationId"])
    expect(indexNamed("AIDraft", "AIDraft_aiAgentId_idx")?.where).toContain(
      "IS NOT NULL",
    )
  })

  test("references only regular tables — never the Message hypertable", () => {
    const targets = ofTable("fks", "AIDraft").map((entry) => entry.tableTo)

    expect(targets.sort()).toEqual(["AIAgent", "Conversation", "Workspace"])
    expect(targets).not.toContain("Message")
    // A deleted conversation or workspace takes its drafts, an agent does not.
    const byTarget = new Map(
      ofTable("fks", "AIDraft").map((entry) => [entry.tableTo, entry.onDelete]),
    )
    expect(byTarget.get("Conversation")).toBe("CASCADE")
    expect(byTarget.get("Workspace")).toBe("CASCADE")
    expect(byTarget.get("AIAgent")).toBe("SET NULL")
  })

  test("is drained before Conversation in the workspace purge", () => {
    const draftedAt = HEAVY_WORKSPACE_TABLES.indexOf("AIDraft")
    const conversationAt = HEAVY_WORKSPACE_TABLES.indexOf("Conversation")

    expect(draftedAt).toBeGreaterThanOrEqual(0)
    expect(draftedAt).toBeLessThan(conversationAt)
  })
})

describe("AIPauseSettings schema", () => {
  test("keeps one workspace row and at most one row per channel", () => {
    const workspaceRow = indexNamed(
      "AIPauseSettings",
      "AIPauseSettings_workspaceId_key",
    )
    const channelRow = indexNamed(
      "AIPauseSettings",
      "AIPauseSettings_workspaceId_inboxId_key",
    )

    expect(workspaceRow).toMatchObject({
      isUnique: true,
      where: '"inboxId" IS NULL',
    })
    expect(columns(workspaceRow as SnapshotEntry)).toEqual(["workspaceId"])
    expect(channelRow).toMatchObject({
      isUnique: true,
      where: '"inboxId" IS NOT NULL',
    })
    expect(columns(channelRow as SnapshotEntry)).toEqual([
      "workspaceId",
      "inboxId",
    ])
  })

  test("lets every setting column be NULL, which is how a channel inherits", () => {
    const byName = new Map(
      ofTable("columns", "AIPauseSettings").map((entry) => [entry.name, entry]),
    )

    for (const column of INHERITABLE_SETTINGS) {
      expect(byName.get(column)?.notNull, column).not.toBe(true)
    }
    // The kill switch is a boolean the resolver reads from the workspace row;
    // it defaults off so an existing row never appears "enabled".
    expect(byName.get("killSwitchEnabled")).toMatchObject({ notNull: true })
    // A deleted schedule falls back to "no schedule" instead of blocking.
    const workingHoursFk = ofTable("fks", "AIPauseSettings").find(
      (entry) => entry.tableTo === "WorkingHours",
    )
    expect(workingHoursFk?.onDelete).toBe("SET NULL")
  })
})

describe("Conversation AI pause columns", () => {
  test("adds only nullable column, so existing rows keep their behaviour", () => {
    const byName = new Map(
      ofTable("columns", "Conversation").map((entry) => [entry.name, entry]),
    )

    for (const column of [
      "aiPauseMode",
      "aiPausedUntil",
      "aiPausedAt",
      "aiPausedByUserId",
    ]) {
      expect(byName.has(column), column).toBe(true)
      expect(byName.get(column)?.notNull, column).not.toBe(true)
    }
    // The pre-existing bot switch is untouched.
    expect(byName.get("botEnabled")).toMatchObject({ notNull: true })
  })

  test("indexes the resume scan and the pause actor", () => {
    expect(
      indexNamed("Conversation", "Conversation_aiPausedUntil_idx")?.where,
    ).toBe('"aiPausedUntil" IS NOT NULL')
    expect(
      indexNamed("Conversation", "Conversation_aiPausedByUserId_idx")?.where,
    ).toBe('"aiPausedByUserId" IS NOT NULL')
  })

  test("rolls out hot-table indexes and FK validation without blocking writes", () => {
    // The transactional schema migration must not scan or index Conversation.
    // Even a comment carrying this word makes the migration runner treat the
    // whole file as non-transactional, so keep it out of the file entirely.
    expect(schemaMigrationSql).not.toMatch(CONCURRENTLY_PATTERN)
    expect(schemaMigrationSql).toContain("SET LOCAL lock_timeout = '5s'")
    expect(schemaMigrationSql.match(CONVERSATION_ALTER_PATTERN)).toHaveLength(1)

    // Transaction locks last until commit, so both statements touching the hot
    // table stay at the end with only metadata work between them and commit.
    const conversationAlterIndex = schemaMigrationSql.indexOf(
      'ALTER TABLE "Conversation"',
    )
    const aidraftConversationFkIndex = schemaMigrationSql.indexOf(
      'ALTER TABLE "AIDraft" ADD CONSTRAINT "AIDraft_conversationId_Conversation_id_fkey"',
    )
    expect(conversationAlterIndex).toBeGreaterThan(
      schemaMigrationSql.indexOf(
        'ALTER TABLE "AIPauseSettings" ADD CONSTRAINT "AIPauseSettings_killSwitchEnabledByUserId_User_id_fkey"',
      ),
    )
    expect(aidraftConversationFkIndex).toBeGreaterThan(conversationAlterIndex)
    expect(
      schemaMigrationSql
        .trimEnd()
        .endsWith(
          'REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
        ),
    ).toBe(true)

    expect(schemaMigrationSql).not.toContain(
      'CREATE INDEX "Conversation_aiPausedUntil_idx"',
    )
    expect(schemaMigrationSql).not.toContain(
      'CREATE INDEX "Conversation_aiPausedByUserId_idx"',
    )
    expect(schemaMigrationSql).toContain(
      'FOREIGN KEY ("aiPausedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID',
    )

    // The unwrapped follow-up is re-runnable and never blocks conversation writes.
    for (const index of [
      "Conversation_aiPausedUntil_idx",
      "Conversation_aiPausedByUserId_idx",
    ]) {
      expect(hotIndexMigrationSql).toContain(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${index}"`,
      )
    }
    expect(hotIndexMigrationSql).toContain(
      'ALTER TABLE "Conversation" VALIDATE CONSTRAINT "Conversation_aiPausedByUserId_User_id_fkey"',
    )
  })
})
