CREATE TABLE "WorkspaceAiDefaults" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"classifyModels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"llmModels" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "MasterAgentConfig" ADD COLUMN "classifyModels" jsonb[] DEFAULT ARRAY[]::jsonb[] NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "WorkspaceAiDefaults_workspaceId_key" ON "WorkspaceAiDefaults" ("workspaceId");--> statement-breakpoint
ALTER TABLE "WorkspaceAiDefaults" ADD CONSTRAINT "WorkspaceAiDefaults_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;