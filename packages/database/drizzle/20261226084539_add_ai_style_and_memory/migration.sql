CREATE TYPE "aiMemorySource" AS ENUM('history', 'used_draft', 'edited_draft', 'manual');
--> statement-breakpoint
CREATE TYPE "aiMemoryStatus" AS ENUM('active', 'superseded', 'archived');
--> statement-breakpoint
CREATE TYPE "aiStyleProfileStatus" AS ENUM('draft', 'active', 'archived');
--> statement-breakpoint
CREATE TABLE "AIMemoryEntry" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint,
	"source" "aiMemorySource" NOT NULL,
	"status" "aiMemoryStatus" NOT NULL,
	"sourceRefId" bigint,
	"tag" text,
	"customerText" text NOT NULL,
	"replyBubbles" text[] NOT NULL,
	"embedding" vector(1536) NOT NULL,
	"embeddingProvider" text NOT NULL,
	"embeddingModelId" text NOT NULL,
	"confidence" double precision NOT NULL,
	"hitCount" integer NOT NULL,
	"lastVerifiedAt" timestamp(6) with time zone
);

--> statement-breakpoint
CREATE TABLE "AIStyleProfile" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint,
	"version" integer NOT NULL,
	"status" "aiStyleProfileStatus" NOT NULL,
	"metrics" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	"sourceStats" jsonb NOT NULL,
	"scanRunId" text,
	"createdById" bigint
);

--> statement-breakpoint
CREATE INDEX "AIDraft_workspaceId_status_createdAt_idx" ON "AIDraft" ("workspaceId","status","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "AIMemoryEntry_workspaceId_inboxId_status_idx" ON "AIMemoryEntry" ("workspaceId","inboxId","status");
--> statement-breakpoint
CREATE INDEX "AIMemoryEntry_workspaceId_embed_status_idx" ON "AIMemoryEntry" ("workspaceId","embeddingProvider","embeddingModelId","status");
--> statement-breakpoint
CREATE INDEX "AIMemoryEntry_embedding_idx" ON "AIMemoryEntry" USING hnsw ("embedding" vector_cosine_ops);
--> statement-breakpoint
CREATE INDEX "AIMemoryEntry_inboxId_idx" ON "AIMemoryEntry" ("inboxId") WHERE "inboxId" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "AIMemoryEntry_workspaceId_source_sourceRefId_key" ON "AIMemoryEntry" ("workspaceId","source","sourceRefId") WHERE "sourceRefId" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "AIStyleProfile_workspaceId_inboxId_status_idx" ON "AIStyleProfile" ("workspaceId","inboxId","status");
--> statement-breakpoint
CREATE UNIQUE INDEX "AIStyleProfile_workspace_global_version_key" ON "AIStyleProfile" ("workspaceId","version") WHERE "inboxId" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "AIStyleProfile_workspace_inbox_version_key" ON "AIStyleProfile" ("workspaceId","inboxId","version") WHERE "inboxId" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "AIStyleProfile_workspace_scanRunId_key" ON "AIStyleProfile" ("workspaceId","scanRunId") WHERE "scanRunId" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "AIStyleProfile_inboxId_idx" ON "AIStyleProfile" ("inboxId") WHERE "inboxId" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "AIStyleProfile_createdById_idx" ON "AIStyleProfile" ("createdById") WHERE "createdById" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "AIMemoryEntry" ADD CONSTRAINT "AIMemoryEntry_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
ALTER TABLE "AIMemoryEntry" ADD CONSTRAINT "AIMemoryEntry_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
ALTER TABLE "AIStyleProfile" ADD CONSTRAINT "AIStyleProfile_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
ALTER TABLE "AIStyleProfile" ADD CONSTRAINT "AIStyleProfile_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
ALTER TABLE "AIStyleProfile" ADD CONSTRAINT "AIStyleProfile_createdById_User_id_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
