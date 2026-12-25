CREATE TABLE "WorkspaceAiModel" (
	"id" bigint PRIMARY KEY NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"provider" varchar(32) NOT NULL,
	"integrationId" bigint,
	"modelId" varchar(200) NOT NULL,
	"label" varchar(200) NOT NULL,
	"source" varchar(16) DEFAULT 'imported' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "WorkspaceAiModel" ADD CONSTRAINT "WorkspaceAiModel_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."Workspace"("id") ON DELETE cascade ON UPDATE cascade;
--> statement-breakpoint
CREATE INDEX "WorkspaceAiModel_workspaceId_idx" ON "WorkspaceAiModel" USING btree ("workspaceId");
--> statement-breakpoint
CREATE UNIQUE INDEX "WorkspaceAiModel_workspace_provider_integration_model_key" ON "WorkspaceAiModel" USING btree ("workspaceId","provider",COALESCE("integrationId", 0),"modelId");
