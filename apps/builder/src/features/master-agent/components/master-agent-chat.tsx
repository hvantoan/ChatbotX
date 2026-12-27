"use client"

import { Markdown } from "@inboxos.io/ui/components/markdown/markdown"
import { Bubble, BubbleContent } from "@inboxos.io/ui/components/ui/bubble"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@inboxos.io/ui/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@inboxos.io/ui/components/ui/input-group"
import { Message, MessageContent } from "@inboxos.io/ui/components/ui/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerViewport,
} from "@inboxos.io/ui/components/ui/message-scroller"
import { Spinner } from "@inboxos.io/ui/components/ui/spinner"
import { useIsTouchDevice } from "@inboxos.io/ui/hooks/use-touch-device"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { SendIcon, SparklesIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type KeyboardEvent, type ReactNode, useState } from "react"
import { toast } from "sonner"
import { shouldSendOnEnter } from "@/lib/keyboard/should-send-on-enter"
import { orpc } from "@/lib/orpc/query"
import type { MasterAgentPageContext } from "../lib/page-context"
import { MasterAgentPendingActionCard } from "./master-agent-pending-action-card"

const POLL_INTERVAL_MS = 2000
const MASTER_AGENT_STEP_LIMIT = 12
const MAX_ERROR_REASON_CHARS = 220

const getEmptyReplyText = (
  item: {
    trace?: {
      errors?: Array<{ message: string }>
      steps?: unknown[]
    } | null
  },
  t: ReturnType<typeof useTranslations<"masterAgent">>,
): string => {
  const lastError = item.trace?.errors?.at(-1)?.message?.trim()
  if (lastError) {
    const reason =
      lastError.length > MAX_ERROR_REASON_CHARS
        ? `${lastError.slice(0, MAX_ERROR_REASON_CHARS)}…`
        : lastError
    return t("emptyReplyWithReason", { reason })
  }
  if ((item.trace?.steps?.length ?? 0) >= MASTER_AGENT_STEP_LIMIT) {
    return t("emptyReplyStepLimit")
  }
  return t("emptyReply")
}

/**
 * The Master Agent chat: describe the task, watch the turn run, then approve
 * the actions it proposed. Confirming is the ONLY way a gated action executes
 * — the agent itself never runs one.
 */
export function MasterAgentChat({
  workspaceId,
  sessionId: controlledSessionId,
  onSessionChange,
  context,
}: {
  workspaceId: string
  /** When the caller owns the active session (the launcher panel does). */
  sessionId?: string | null
  onSessionChange?: (sessionId: string | null) => void
  /** The page the operator is on, forwarded with every turn. */
  context?: MasterAgentPageContext | null
}) {
  const t = useTranslations("masterAgent")
  const queryClient = useQueryClient()
  const isTouchDevice = useIsTouchDevice()
  const [message, setMessage] = useState("")
  const [ownSessionId, setOwnSessionId] = useState<string | null>(null)
  const sessionId =
    controlledSessionId === undefined ? ownSessionId : controlledSessionId
  const setSessionId = (next: string | null) => {
    setOwnSessionId(next)
    onSessionChange?.(next)
  }

  const getSession = orpc.masterAgentAPIs.getMasterAgentSessionAPI
  const session = useQuery({
    ...getSession.queryOptions({
      input: { workspaceId, sessionId: sessionId ?? "" },
    }),
    enabled: sessionId !== null,
    // One turn is one queued job; poll until it finishes, then stop.
    refetchInterval: (query) =>
      query.state.data?.status === "pending" ? POLL_INTERVAL_MS : false,
  })

  const send = useMutation(
    orpc.masterAgentAPIs.sendMasterAgentMessageAPI.mutationOptions({
      onSuccess: (view) => {
        setSessionId(view.sessionId)
        setMessage("")
        queryClient.setQueryData(
          getSession.queryKey({
            input: { workspaceId, sessionId: view.sessionId },
          }),
          view,
        )
      },
      onError: () => toast.error(t("errors.sendFailed")),
    }),
  )

  const confirm = useMutation(
    orpc.masterAgentAPIs.confirmMasterAgentPendingActionAPI.mutationOptions({
      // An API rejection is a successful RPC with status `failed` (the row is
      // terminal by design), not a mutation error — surface it before the
      // refresh removes the pending card.
      onSuccess: async (view) => {
        if (view.status === "failed") {
          toast.error(t("errors.confirmExecutionFailed"))
        }
        await queryClient.invalidateQueries({ queryKey: getSession.key() })
      },
      onError: () => toast.error(t("errors.confirmFailed")),
    }),
  )

  const reject = useMutation(
    orpc.masterAgentAPIs.rejectMasterAgentPendingActionAPI.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: getSession.key() })
      },
      onError: () => toast.error(t("errors.rejectFailed")),
    }),
  )
  // The confirm executes the stored API call server-side; the session read
  // only reflects the settled row once it finishes, so the card disables
  // both buttons while either decision is in flight.
  const deciding = confirm.isPending || reject.isPending
  const working = send.isPending || session.data?.status === "pending"
  const messages = session.data?.messages ?? []
  const pendingActions = (session.data?.pendingActions ?? []).filter(
    (action) => action.status === "pending",
  )

  const submit = () => {
    const text = message.trim()
    if (!text || working) {
      return
    }
    send.mutate({
      workspaceId,
      message: text,
      sessionId: sessionId ?? undefined,
      context: context ?? undefined,
    })
  }

  // Enter sends on a hardware keyboard, Shift+Enter inserts a newline. A touch
  // keyboard keeps Enter for the newline (most have no Shift key), so sending
  // there is the Send button, or Ctrl/Cmd+Enter. `shouldSendOnEnter` owns the
  // IME rules, including Safari's keyCode 229 where the composition has already
  // ended but the keypress is still the IME's.
  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!shouldSendOnEnter(event, isTouchDevice)) {
      return
    }
    event.preventDefault()
    submit()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageScroller key={sessionId ?? "new"}>
        <MessageScrollerViewport>
          {messages.length === 0 ? (
            <Empty className="border-0 p-6">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SparklesIcon />
                </EmptyMedia>
                <EmptyDescription>{t("empty")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}

          {messages.map((item) => {
            const isUser = item.role === "user"
            let body: ReactNode = (
              <span
                className={
                  item.status === "failed"
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              >
                {getEmptyReplyText(item, t)}
              </span>
            )
            if (isUser) {
              body = <p className="whitespace-pre-wrap">{item.content}</p>
            } else if (item.content) {
              body = (
                <Markdown labels={{ imageHidden: t("markdown.imageHidden") }}>
                  {item.content}
                </Markdown>
              )
            } else if (item.status === "pending") {
              body = (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Spinner />
                  {t("thinking")}
                </span>
              )
            }
            return (
              <Message
                align={isUser ? "end" : "start"}
                className="text-sm"
                key={item.id}
              >
                <MessageContent>
                  <Bubble
                    align={isUser ? "end" : "start"}
                    variant={isUser ? "default" : "ghost"}
                  >
                    <BubbleContent>{body}</BubbleContent>
                  </Bubble>
                </MessageContent>
              </Message>
            )
          })}

          {pendingActions.length === 0 ? null : (
            <div className="flex flex-col gap-2">
              <h2 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {t("pendingActionsTitle")}
              </h2>
              {pendingActions.map((action) => (
                <MasterAgentPendingActionCard
                  action={action}
                  isDeciding={
                    deciding &&
                    (confirm.variables?.actionId === action.id ||
                      reject.variables?.actionId === action.id)
                  }
                  key={action.id}
                  onConfirm={(actionId) =>
                    confirm.mutate({ workspaceId, actionId })
                  }
                  onReject={(actionId) =>
                    reject.mutate({ workspaceId, actionId })
                  }
                  workspaceId={workspaceId}
                />
              ))}
            </div>
          )}
        </MessageScrollerViewport>
        <MessageScrollerButton label={t("panel.scrollToEnd")} />
      </MessageScroller>

      <div className="shrink-0 border-t p-3">
        <InputGroup>
          <InputGroupTextarea
            className="max-h-[7.25rem] min-h-[3.5rem]! overflow-y-auto leading-5"
            disabled={working}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={onComposerKeyDown}
            placeholder={t("placeholder")}
            rows={2}
            value={message}
          />
          <InputGroupAddon align="block-end" className="justify-end">
            <InputGroupButton
              disabled={working || message.trim().length === 0}
              onClick={submit}
              size="sm"
              variant="default"
            >
              {working ? <Spinner data-icon="inline-start" /> : <SendIcon />}
              {t("send")}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </div>
  )
}
