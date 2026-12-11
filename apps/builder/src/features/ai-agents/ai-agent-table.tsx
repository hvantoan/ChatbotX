"use client"

import type { AIAgentModel, WorkspaceModel } from "@inboxos.io/database/types"
import { DataTable } from "@inboxos.io/ui/components/data-table/data-table"
import { DataTableToolbar } from "@inboxos.io/ui/components/data-table/data-table-toolbar"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@inboxos.io/ui/components/ui/card"
import { useDataTable } from "@inboxos.io/ui/hooks/use-data-table"
import { MessagesSquareIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { use, useMemo, useState } from "react"
import { DeleteAIAgentsDialog } from "@/features/ai-agents/delete-ai-agent"
import { useInvalidateAIAgents } from "@/features/ai-agents/hooks/use-ai-agents"
import type { listAIAgents } from "@/features/ai-agents/queries"
import { UpdateAIAgentDialog } from "@/features/ai-agents/update-ai-agent"
import type { listIntegrationOpenaiCompatible } from "@/features/integration-openai-compatible/queries"
import { TemplateLockedList } from "@/features/templates/components/lock-context"
import type { AIAgentActionOptions } from "./components/ai-actions-field"
import { AutoReplyUnrepliedDialog } from "./components/auto-reply-unreplied-dialog"
import { BotReplyDelayDialog } from "./components/bot-reply-delay-dialog"
import { ChangeDefault } from "./components/change-default"
import { CreateAIAgentDialog } from "./create-ai-agent"
import {
  type AIAgentDataTableRowAction,
  getAIAgentsColumns,
} from "./table-columns"

type AIAgentsTableProps = {
  workspaceId: string
  promises: Promise<
    [
      Awaited<ReturnType<typeof listAIAgents>>,
      Awaited<ReturnType<typeof listIntegrationOpenaiCompatible>>,
      WorkspaceModel,
      AIAgentActionOptions,
    ]
  >
}

export function AIAgentsTable({ workspaceId, promises }: AIAgentsTableProps) {
  const [
    { data, pageCount },
    openaiCompatibleIntegrations,
    workspace,
    actionOptions,
  ] = use(promises)

  const t = useTranslations()
  const router = useRouter()
  const invalidateAIAgents = useInvalidateAIAgents()

  const [rowAction, setRowAction] =
    useState<AIAgentDataTableRowAction<AIAgentModel> | null>(null)
  // The unanswered-message sweep is a workspace setting, not a per-agent one,
  // so its dialog is opened from the card header instead of a row menu.
  const [autoReplyDialogOpen, setAutoReplyDialogOpen] = useState(false)

  const columns = useMemo(
    () =>
      getAIAgentsColumns({
        setRowAction,
        t,
      }),
    [t],
  )

  const { table } = useDataTable({
    data,
    columns,
    pageCount,
    initialState: {
      sorting: [{ id: "createdAt", desc: true }],
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow: AIAgentModel) => originalRow.id,
    shallow: false,
    clearOnDefault: true,
  })

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div className="space-y-1.5">
          <CardTitle className="font-bold text-xl">
            {t("aiAgent.name")}
          </CardTitle>
          <CardDescription>{t("aiAgent.description")}</CardDescription>
        </div>
        <Button
          onClick={() => setAutoReplyDialogOpen(true)}
          type="button"
          variant="outline"
        >
          <MessagesSquareIcon aria-hidden className="size-4" />
          {t("fields.autoReplyUnrepliedEnabled.label")}
        </Button>
      </CardHeader>
      <CardContent>
        <TemplateLockedList
          resourceKind="aiAgent"
          rows={data}
          workspaceId={workspaceId}
        >
          <DataTable table={table}>
            <DataTableToolbar table={table}>
              <CreateAIAgentDialog
                actionOptions={actionOptions}
                onSuccess={() => {
                  router.refresh()
                  invalidateAIAgents()
                }}
                openaiCompatibleIntegrations={openaiCompatibleIntegrations}
                workspaceId={workspaceId}
              />
            </DataTableToolbar>
          </DataTable>

          <DeleteAIAgentsDialog
            agents={rowAction?.row.original ? [rowAction?.row.original] : []}
            onOpenChange={() => setRowAction(null)}
            onSuccess={() => {
              rowAction?.row.toggleSelected(false)
              router.refresh()
              invalidateAIAgents()
            }}
            open={rowAction?.variant === "delete"}
            showTrigger={false}
            workspaceId={workspaceId}
          />

          <UpdateAIAgentDialog
            actionOptions={actionOptions}
            agent={rowAction?.row.original || null}
            onOpenChange={() => setRowAction(null)}
            onSuccess={() => {
              router.refresh()
              invalidateAIAgents()
            }}
            open={rowAction?.variant === "update"}
            openaiCompatibleIntegrations={openaiCompatibleIntegrations}
            workspaceId={workspaceId}
          />

          <ChangeDefault
            aiAgent={rowAction?.row.original || null}
            onOpenChange={() => setRowAction(null)}
            onSuccess={() => {
              router.refresh()
              invalidateAIAgents()
            }}
            open={rowAction?.variant === "toggleDefault"}
          />

          <BotReplyDelayDialog
            onOpenChange={() => setRowAction(null)}
            onSuccess={() => {
              router.refresh()
            }}
            open={rowAction?.variant === "botReplyDelay"}
            smartResponseDelaySeconds={workspace.smartResponseDelaySeconds}
            workspaceId={workspaceId}
          />

          <AutoReplyUnrepliedDialog
            autoReplyUnrepliedEnabled={workspace.autoReplyUnrepliedEnabled}
            autoReplyUnrepliedWindowHours={
              workspace.autoReplyUnrepliedWindowHours
            }
            onOpenChange={setAutoReplyDialogOpen}
            onSuccess={() => {
              // The card is server-rendered from `workspaceService`; refreshing
              // re-reads it, and the service invalidates the workspace cache
              // tag on write, so this is the invalidation for these fields.
              router.refresh()
            }}
            open={autoReplyDialogOpen}
            workspaceId={workspaceId}
          />
        </TemplateLockedList>
      </CardContent>
    </Card>
  )
}
