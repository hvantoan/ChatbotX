import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core"
import { sharedColumns, timestampConfig } from "../../partials/shared"

/**
 * Retired: the enterprise license gate is gone and the edition alone unlocks
 * enterprise features. The table is kept (and still migrated) only so removing
 * the license code required no `DROP TABLE` migration; nothing reads or writes
 * it. Delete it in a release that is allowed to ship a schema migration.
 */
export const licenseModel = pgTable(
  "License",
  {
    ...sharedColumns,
    licenseId: text().notNull(),
    token: text().notNull(),
    expiresAt: timestamp(timestampConfig).notNull(),
  },
  (table) => [uniqueIndex("License_licenseId_key").on(table.licenseId)],
)
