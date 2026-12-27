CREATE TABLE "WorkspaceAiModel" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"provider" varchar(32) NOT NULL,
	"integrationId" bigint,
	"modelId" varchar(200) NOT NULL,
	"label" varchar(200) NOT NULL,
	"source" varchar(16) DEFAULT 'imported' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"capabilities" jsonb DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX "WorkspaceAiModel_workspaceId_idx" ON "WorkspaceAiModel" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "WorkspaceAiModel_workspace_provider_integration_model_key" ON "WorkspaceAiModel" ("workspaceId","provider",COALESCE("integrationId", 0),"modelId");--> statement-breakpoint
ALTER TABLE "WorkspaceAiModel" ADD CONSTRAINT "WorkspaceAiModel_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;