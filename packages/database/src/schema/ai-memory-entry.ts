import { sql } from "drizzle-orm"
import {
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core"
import {
  type AiMemorySource,
  type AiMemoryStatus,
  aiMemorySources,
  aiMemoryStatuses,
} from "../partials/ai-style"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const aiMemorySource = pgEnum(
  "aiMemorySource",
  aiMemorySources.options as [string, ...string[]],
)

export const aiMemoryStatus = pgEnum(
  "aiMemoryStatus",
  aiMemoryStatuses.options as [string, ...string[]],
)

/** Mẫu hội thoại đã ẩn danh PII cho bộ nhớ vector tăng trưởng L2, gắn chặt nguồn embedding để không trộn không gian vector. */
export const aiMemoryEntryModel = pgTable(
  "AIMemoryEntry",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString().references(() => inboxModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    source: aiMemorySource().$type<AiMemorySource>().notNull(),
    status: aiMemoryStatus().$type<AiMemoryStatus>().notNull(),
    sourceRefId: bigintAsString(),
    tag: text(),
    customerText: text().notNull(),
    replyBubbles: text().array().notNull(),
    embedding: vector("embedding", { dimensions: 1536 }).notNull(),
    embeddingProvider: text().notNull(),
    embeddingModelId: text().notNull(),
    confidence: doublePrecision().notNull(),
    hitCount: integer().notNull(),
    lastVerifiedAt: timestamp(timestampConfig),
  },
  (table) => [
    index("AIMemoryEntry_workspaceId_inboxId_status_idx").on(
      table.workspaceId,
      table.inboxId,
      table.status,
    ),
    index("AIMemoryEntry_workspaceId_embed_status_idx").on(
      table.workspaceId,
      table.embeddingProvider,
      table.embeddingModelId,
      table.status,
    ),
    index("AIMemoryEntry_embedding_idx").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops"),
    ),
    index("AIMemoryEntry_inboxId_idx")
      .on(table.inboxId)
      .where(sql`${table.inboxId} IS NOT NULL`),
    uniqueIndex("AIMemoryEntry_workspaceId_source_sourceRefId_key")
      .on(table.workspaceId, table.source, table.sourceRefId)
      .where(sql`${table.sourceRefId} IS NOT NULL`),
  ],
)
