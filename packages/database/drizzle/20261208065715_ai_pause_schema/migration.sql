SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- Transactional on purpose: every statement here can run inside one
-- transaction, so the runner wraps the file atomically and a failure leaves no
-- partial state. The two partial indexes on hot Conversation rows and validation
-- of its new FK live in the next migration
-- (ai_pause_conversation_hot_indexes): an online index build cannot run in a
-- transaction, and a plain build would block conversation writes.
CREATE TYPE "aiDraftReason" AS ENUM('ai_paused', 'bot_off');--> statement-breakpoint
CREATE TYPE "aiDraftSkipReason" AS ENUM('staff_replied', 'new_customer_message', 'dismissed', 'conversation_closed', 'ai_resumed');--> statement-breakpoint
CREATE TYPE "aiDraftStatus" AS ENUM('pending', 'used', 'edited', 'skipped');--> statement-breakpoint
CREATE TYPE "aiPauseDefaultMode" AS ENUM('running', 'paused');--> statement-breakpoint
CREATE TYPE "aiPauseScheduleDirection" AS ENUM('pause_during_hours', 'pause_outside_hours');--> statement-breakpoint
CREATE TYPE "aiPauseMode" AS ENUM('indefinite', 'timed', 'staff_reply', 'running_override');--> statement-breakpoint
CREATE TABLE "AIDraft" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"conversationId" bigint NOT NULL,
	"triggerMessageId" bigint NOT NULL,
	"content" text NOT NULL,
	"status" "aiDraftStatus" DEFAULT 'pending'::"aiDraftStatus" NOT NULL,
	"skipReason" "aiDraftSkipReason",
	"reason" "aiDraftReason" NOT NULL,
	"sentMessageId" bigint,
	"aiAgentId" bigint,
	"resolvedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AIPauseSettings" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint,
	"staffReplyAutoPauseEnabled" boolean,
	"staffReplyAutoPauseMinutes" integer,
	"workingHoursId" bigint,
	"scheduleDirection" "aiPauseScheduleDirection",
	"defaultMode" "aiPauseDefaultMode",
	"killSwitchEnabled" boolean DEFAULT false NOT NULL,
	"killSwitchEnabledAt" timestamp(6) with time zone,
	"killSwitchEnabledByUserId" bigint,
	"killSwitchReason" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AIDraft_workspaceId_conversationId_triggerMessageId_key" ON "AIDraft" ("workspaceId","conversationId","triggerMessageId");--> statement-breakpoint
CREATE INDEX "AIDraft_workspaceId_conversationId_status_idx" ON "AIDraft" ("workspaceId","conversationId","status");--> statement-breakpoint
CREATE INDEX "AIDraft_conversationId_idx" ON "AIDraft" ("conversationId");--> statement-breakpoint
CREATE INDEX "AIDraft_aiAgentId_idx" ON "AIDraft" ("aiAgentId") WHERE "aiAgentId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AIPauseSettings_workspaceId_key" ON "AIPauseSettings" ("workspaceId") WHERE "inboxId" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AIPauseSettings_workspaceId_inboxId_key" ON "AIPauseSettings" ("workspaceId","inboxId") WHERE "inboxId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AIPauseSettings_workspaceId_idx" ON "AIPauseSettings" ("workspaceId");--> statement-breakpoint
CREATE INDEX "AIPauseSettings_inboxId_idx" ON "AIPauseSettings" ("inboxId") WHERE "inboxId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AIPauseSettings_workingHoursId_idx" ON "AIPauseSettings" ("workingHoursId") WHERE "workingHoursId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AIPauseSettings_killSwitchEnabledByUserId_idx" ON "AIPauseSettings" ("killSwitchEnabledByUserId") WHERE "killSwitchEnabledByUserId" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "AIDraft" ADD CONSTRAINT "AIDraft_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AIDraft" ADD CONSTRAINT "AIDraft_aiAgentId_AIAgent_id_fkey" FOREIGN KEY ("aiAgentId") REFERENCES "AIAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AIPauseSettings" ADD CONSTRAINT "AIPauseSettings_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AIPauseSettings" ADD CONSTRAINT "AIPauseSettings_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AIPauseSettings" ADD CONSTRAINT "AIPauseSettings_workingHoursId_WorkingHours_id_fkey" FOREIGN KEY ("workingHoursId") REFERENCES "WorkingHours"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AIPauseSettings" ADD CONSTRAINT "AIPauseSettings_killSwitchEnabledByUserId_User_id_fkey" FOREIGN KEY ("killSwitchEnabledByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
-- The hot-table statements are last: their locks are held until commit, so
-- nothing slower than these two metadata-only statements runs while writes wait.
-- One ALTER takes the Conversation lock once. The FK is NOT VALID because
-- validating here would scan the table while this transaction holds its lock.
ALTER TABLE "Conversation"
  ADD COLUMN "aiPauseMode" "aiPauseMode",
  ADD COLUMN "aiPausedUntil" timestamp(6) with time zone,
  ADD COLUMN "aiPausedAt" timestamp(6) with time zone,
  ADD COLUMN "aiPausedByUserId" bigint,
  ADD CONSTRAINT "Conversation_aiPausedByUserId_User_id_fkey" FOREIGN KEY ("aiPausedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "AIDraft" ADD CONSTRAINT "AIDraft_conversationId_Conversation_id_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;