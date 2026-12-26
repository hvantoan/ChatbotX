"use client"

import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Textarea } from "@inboxos.io/ui/components/ui/textarea"
import { cn } from "@inboxos.io/ui/lib/utils"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { SparklesIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { maxPerPage } from "@/lib/shared-request"

type AiDraftPanelProps = {
  workspaceId: string
  conversationId: string
  /** Insert the draft into the composer; the send then resolves it. */
  onUse: (text: string, draftId: string, originalContent?: string) => void
  /** The draft already sits in the composer — keep the panel (and query) out of the way until the text is cleared. */
  suppressed?: boolean
}

/** Drafts longer than this collapse behind a show-more toggle. */
const COLLAPSE_THRESHOLD_CHARS = 280

const REASON_LABEL_KEY = {
  ai_paused: "aiPause.draft.reasonAiPaused",
  bot_off: "aiPause.draft.reasonBotOff",
} as const

type DraftView = {
  id: string
  content: string
  reason: keyof typeof REASON_LABEL_KEY
  createdAt: Date | string
  aiAgentId: string | null
}

function DraftPanelBody({
  draft,
  agentName,
  isDismissing,
  onDismiss,
  onUse,
}: {
  draft: DraftView
  agentName?: string | null
  isDismissing: boolean
  onDismiss: () => void
  onUse: (text: string, draftId: string, originalContent?: string) => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editedContent, setEditedContent] = useState(draft.content)
  const collapsible = draft.content.length > COLLAPSE_THRESHOLD_CHARS
  const isModified = editedContent.trim() !== draft.content.trim()

  return (
    <section
      aria-label={t("aiPause.draft.title")}
      className="mx-3 mt-3 shrink-0 rounded-xl border bg-info/10 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-sm">
          <SparklesIcon aria-hidden className="size-4 shrink-0" />
          <span>{t("aiPause.draft.title")}</span>
          <span className="truncate text-muted-foreground">
            · {t(REASON_LABEL_KEY[draft.reason])}
          </span>
          {isModified ? (
            <Badge className="bg-warning/15 text-warning" variant="secondary">
              {t("aiPause.draft.editedBadge")}
            </Badge>
          ) : null}
        </p>
        <Button
          onClick={() => setEditing((value) => !value)}
          size="sm"
          type="button"
          variant="outline"
        >
          {editing ? t("aiPause.draft.doneEditing") : t("aiPause.draft.edit")}
        </Button>
        <Button
          onClick={() => onUse(editedContent, draft.id, draft.content)}
          size="sm"
          type="button"
        >
          {isModified ? t("aiPause.draft.useEdited") : t("aiPause.draft.use")}
        </Button>
        <Button
          disabled={isDismissing}
          onClick={onDismiss}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("aiPause.draft.dismiss")}
        </Button>
      </div>
      {editing ? (
        <Textarea
          className="mt-2 bg-background text-sm"
          onChange={(event) => setEditedContent(event.target.value)}
          rows={4}
          value={editedContent}
        />
      ) : (
        <p
          className={cn(
            "mt-1.5 whitespace-pre-line text-sm",
            collapsible && !expanded && "line-clamp-4",
          )}
        >
          {editedContent}
        </p>
      )}
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {t("aiPause.draft.producedAt", {
            time: format.dateTime(
              draft.createdAt instanceof Date
                ? draft.createdAt
                : new Date(draft.createdAt),
              {
                hour: "2-digit",
                minute: "2-digit",
                day: "2-digit",
                month: "2-digit",
              },
            ),
          })}
          {agentName
            ? ` · ${t("aiPause.draft.producedBy", { agent: agentName })}`
            : null}
        </span>
        {collapsible && (
          <Button
            onClick={() => setExpanded((value) => !value)}
            size="sm"
            type="button"
            variant="link"
          >
            {expanded
              ? t("aiPause.draft.showLess")
              : t("aiPause.draft.showMore")}
          </Button>
        )}
      </div>
    </section>
  )
}

/**
 * The worker's pending AI suggestion above the composer. It never sends
 * anything itself: Use hands the text to the composer (the eventual send
 * resolves the draft as used/edited via `aiDraftResolution`), Dismiss marks
 * it skipped. A 15s poll picks up drafts the worker produces and drops ones
 * it skipped after a staff reply or a newer customer message.
 */
export function AiDraftPanel({
  workspaceId,
  conversationId,
  onUse,
  suppressed = false,
}: AiDraftPanelProps) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const { data } = useQuery(
    orpc.aiPauseAPIs.getLatestDraft.queryOptions({
      input: { workspaceId, conversationId },
      enabled: Boolean(workspaceId && conversationId) && !suppressed,
      refetchInterval: 15_000,
      retry: false,
    }),
  )

  // Who produced it: the draft only stores the agent's id, so the roster of
  // AI agents (cached) turns it into the name the team recognises. Only asked
  // for while a draft actually names an agent.
  const aiAgentId = data?.draft?.aiAgentId ?? null
  const agents = useQuery(
    orpc.aiAgentsAPI.listAIAgentsAPI.queryOptions({
      input: { workspaceId, perPage: maxPerPage },
      enabled: Boolean(aiAgentId),
      retry: false,
      select: (response) => response.data,
    }),
  )

  const dismissMutation = useMutation({
    mutationFn: (draftId: string) =>
      client.aiPauseAPIs.markDraft({
        workspaceId,
        draftId,
        status: "skipped",
        skipReason: "dismissed",
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: orpc.aiPauseAPIs.key() }),
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("aiPause.errors.draftFailed"),
      )
    },
  })

  if (suppressed || !data?.draft) {
    return null
  }

  // Narrowed once: the guarded `data.draft` is not re-narrowed at every use.
  const draft = data.draft

  return (
    <DraftPanelBody
      agentName={
        agents.data?.find((agent) => String(agent.id) === aiAgentId)?.name ??
        null
      }
      draft={draft}
      isDismissing={dismissMutation.isPending}
      key={draft.id}
      onDismiss={() => dismissMutation.mutate(draft.id)}
      onUse={onUse}
    />
  )
}
