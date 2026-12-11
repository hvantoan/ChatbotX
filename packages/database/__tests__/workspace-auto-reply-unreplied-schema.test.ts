import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

// CB-76: the sweep switch and its lookback window are DB-defaulted columns, so
// the generated migration — not the TypeScript `.default()` — is the proof
// (see the `.default()` trap in `.agents/skills/drizzle-database/SKILL.md`).
const MIGRATION = "20261211165441_add_auto_reply_unreplied"
const drizzleDirectory = join(import.meta.dirname, "../drizzle")
const migrationSql = readFileSync(
  join(drizzleDirectory, MIGRATION, "migration.sql"),
  "utf8",
)

type SnapshotEntry = {
  default?: string | null
  entityType: string
  name: string
  notNull?: boolean
  schema?: string
  table?: string
  type?: string
}

type Snapshot = { ddl: SnapshotEntry[] }

const snapshot = JSON.parse(
  readFileSync(join(drizzleDirectory, MIGRATION, "snapshot.json"), "utf8"),
) as Snapshot

const workspaceColumn = (name: string): SnapshotEntry | undefined =>
  snapshot.ddl.find(
    (entry) =>
      entry.entityType === "columns" &&
      entry.table === "Workspace" &&
      entry.name === name,
  )

const ALTER_TABLE_PATTERN = /ALTER TABLE "([^"]+)"/g
const DESTRUCTIVE_STATEMENT_PATTERN = /(?:^|\n)\s*(?:UPDATE|DELETE|DROP)\b/

describe("Workspace.autoReplyUnreplied* columns", () => {
  test("the switch is a not-null boolean that defaults to false", () => {
    expect(workspaceColumn("autoReplyUnrepliedEnabled")).toMatchObject({
      type: "boolean",
      notNull: true,
      default: "false",
    })
  })

  test("the lookback window is a not-null integer that defaults to 24 hours", () => {
    expect(workspaceColumn("autoReplyUnrepliedWindowHours")).toMatchObject({
      type: "integer",
      notNull: true,
      default: "24",
    })
  })

  test("withdrawing the feature cannot orphan them: no other table is touched", () => {
    // Both columns exist so an ADD COLUMN on an existing workspace row lands
    // with a value; the migration must not need a backfill step or a second
    // table.
    const alters = migrationSql.match(ALTER_TABLE_PATTERN) ?? []
    expect(alters).toEqual([
      'ALTER TABLE "Workspace"',
      'ALTER TABLE "Workspace"',
    ])
    expect(migrationSql).not.toMatch(DESTRUCTIVE_STATEMENT_PATTERN)
  })

  test("the SQL carries the defaults explicitly (not a bare DEFAULT)", () => {
    expect(migrationSql).toContain(
      'ADD COLUMN "autoReplyUnrepliedEnabled" boolean DEFAULT false NOT NULL',
    )
    expect(migrationSql).toContain(
      'ADD COLUMN "autoReplyUnrepliedWindowHours" integer DEFAULT 24 NOT NULL',
    )
  })
})
