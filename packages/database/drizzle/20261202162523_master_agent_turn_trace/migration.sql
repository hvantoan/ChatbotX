CREATE TABLE "MasterAgentTurnTrace" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"sessionId" text NOT NULL,
	"messageId" bigint NOT NULL,
	"trace" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "MasterAgentTurnTrace_workspaceId_idx" ON "MasterAgentTurnTrace" ("workspaceId");--> statement-breakpoint
CREATE INDEX "MasterAgentTurnTrace_workspaceId_sessionId_idx" ON "MasterAgentTurnTrace" ("workspaceId","sessionId");--> statement-breakpoint
CREATE UNIQUE INDEX "MasterAgentTurnTrace_messageId_key" ON "MasterAgentTurnTrace" ("messageId");--> statement-breakpoint
ALTER TABLE "MasterAgentTurnTrace" ADD CONSTRAINT "MasterAgentTurnTrace_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "MasterAgentTurnTrace" ADD CONSTRAINT "MasterAgentTurnTrace_messageId_MasterAgentMessage_id_fkey" FOREIGN KEY ("messageId") REFERENCES "MasterAgentMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;