import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { HEAVY_WORKSPACE_TABLES } from "../src/repositories/workspace-purge"

type SnapshotEntry = {
  columns?: Array<string | { value: string }>
  entityType: string
  isUnique?: boolean
  name: string
  onDelete?: string
  table?: string
  tableTo?: string
}

type Snapshot = { ddl: SnapshotEntry[] }

const MIGRATION_DIRECTORY = /^\d+_/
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

const TABLE = "MasterAgentTurnTrace"
const ofTable = (entityType: string) =>
  snapshot.ddl.filter(
    (entry) => entry.entityType === entityType && entry.table === TABLE,
  )
const columns = (entry: SnapshotEntry) =>
  (entry.columns ?? []).map((column) =>
    typeof column === "string" ? column : column.value,
  )

describe("MasterAgentTurnTrace schema", () => {
  test("keeps one trace per turn, keyed to the workspace and the assistant row", () => {
    const byName = new Map(
      ofTable("columns").map((entry) => [entry.name, entry]),
    )

    expect([...byName.keys()].sort()).toEqual([
      "createdAt",
      "id",
      "messageId",
      "sessionId",
      "trace",
      "updatedAt",
      "workspaceId",
    ])
    for (const required of ["workspaceId", "sessionId", "messageId", "trace"]) {
      expect(byName.get(required)).toMatchObject({ notNull: true })
    }
    // The trace is the row's whole payload; no column of it is optional.
    expect(byName.get("trace")).toMatchObject({ type: "jsonb" })
  })

  test("cascades with both the workspace and the message it belongs to", () => {
    const foreignKeys = ofTable("fks")

    expect(
      foreignKeys.map((entry) => ({
        columns: columns(entry),
        onDelete: entry.onDelete,
        tableTo: entry.tableTo,
      })),
    ).toEqual(
      expect.arrayContaining([
        { columns: ["workspaceId"], onDelete: "CASCADE", tableTo: "Workspace" },
        {
          columns: ["messageId"],
          onDelete: "CASCADE",
          tableTo: "MasterAgentMessage",
        },
      ]),
    )
  })

  test("indexes every foreign key and the one-trace-per-turn rule", () => {
    const indexes = ofTable("indexes").map((entry) => ({
      columns: columns(entry),
      isUnique: entry.isUnique === true,
      name: entry.name,
    }))

    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ columns: ["workspaceId"] }),
        expect.objectContaining({ columns: ["workspaceId", "sessionId"] }),
        expect.objectContaining({ columns: ["messageId"], isUnique: true }),
      ]),
    )
  })

  test("is drained in bounded batches before the workspace cascade", () => {
    expect(HEAVY_WORKSPACE_TABLES).toContain(TABLE)
  })
})
