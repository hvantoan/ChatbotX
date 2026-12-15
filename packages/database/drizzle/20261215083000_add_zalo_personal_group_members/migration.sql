CREATE TYPE "zaloPersonalGroupMembershipStatus" AS ENUM('active', 'left', 'not_found');--> statement-breakpoint
CREATE TYPE "zaloPersonalGroupRole" AS ENUM('owner', 'admin', 'member');--> statement-breakpoint
CREATE TABLE "ZaloPersonalGroupMember" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"groupId" text NOT NULL,
	"memberUid" text NOT NULL,
	"displayName" text NOT NULL,
	"zaloName" text NOT NULL,
	"avatar" text,
	"role" "zaloPersonalGroupRole" NOT NULL,
	"syncedAt" timestamp(6) with time zone,
	"lastEventAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "ZaloPersonalGroup" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"groupId" text NOT NULL,
	"name" text,
	"avatar" text,
	"totalMember" integer NOT NULL,
	"returnedCount" integer NOT NULL,
	"isTruncated" boolean NOT NULL,
	"creatorId" text,
	"adminIds" jsonb NOT NULL,
	"membershipStatus" "zaloPersonalGroupMembershipStatus" NOT NULL,
	"needsReconcile" boolean NOT NULL,
	"syncedAt" timestamp(6) with time zone,
	"lastEventAt" timestamp(6) with time zone,
	"snapshotStartedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE INDEX "ZaloPersonalGroupMember_workspaceId_idx" ON "ZaloPersonalGroupMember" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ZaloPersonalGroupMember_inboxId_idx" ON "ZaloPersonalGroupMember" ("inboxId");--> statement-breakpoint
CREATE UNIQUE INDEX "ZaloPersonalGroupMember_inboxId_groupId_memberUid_key" ON "ZaloPersonalGroupMember" ("inboxId","groupId","memberUid");--> statement-breakpoint
CREATE INDEX "ZaloPersonalGroup_workspaceId_idx" ON "ZaloPersonalGroup" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ZaloPersonalGroup_inboxId_idx" ON "ZaloPersonalGroup" ("inboxId");--> statement-breakpoint
CREATE UNIQUE INDEX "ZaloPersonalGroup_inboxId_groupId_key" ON "ZaloPersonalGroup" ("inboxId","groupId");--> statement-breakpoint
ALTER TABLE "ZaloPersonalGroupMember" ADD CONSTRAINT "ZaloPersonalGroupMember_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ZaloPersonalGroupMember" ADD CONSTRAINT "ZaloPersonalGroupMember_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ZaloPersonalGroup" ADD CONSTRAINT "ZaloPersonalGroup_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ZaloPersonalGroup" ADD CONSTRAINT "ZaloPersonalGroup_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
