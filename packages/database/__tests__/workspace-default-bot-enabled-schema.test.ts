import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const MIGRATION = "20261230091737_add_workspace_default_bot_enabled"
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

describe("Workspace.defaultBotEnabled column", () => {
  test("is a not-null boolean that defaults to false", () => {
    expect(workspaceColumn("defaultBotEnabled")).toMatchObject({
      type: "boolean",
      notNull: true,
      default: "false",
    })
  })

  test("only alters Workspace with no destructive statements", () => {
    const alters = migrationSql.match(ALTER_TABLE_PATTERN) ?? []
    expect(alters).toEqual(['ALTER TABLE "Workspace"'])
    expect(migrationSql).not.toMatch(DESTRUCTIVE_STATEMENT_PATTERN)
  })

  test("carries an explicit SQL default", () => {
    expect(migrationSql).toContain(
      'ADD COLUMN "defaultBotEnabled" boolean DEFAULT false NOT NULL',
    )
  })
})
