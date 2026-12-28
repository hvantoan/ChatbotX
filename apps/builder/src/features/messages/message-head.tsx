"use client"

import { channelTypes } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, BotIcon, UserRoundIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { AiPauseBadge } from "@/features/ai-pause/components/ai-pause-badge"
import { contactDisplayName } from "@/features/contacts/lib/contact-display-name"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { useChatStore } from "../chat/store/chat-store-provider"
import { enableBotAction } from "../conversations/actions/enable-bot.action"
import { ThreadControlPassButton } from "../conversations/components/thread-control-pass-button"
import { ThreadControlReleaseButton } from "../conversations/components/thread-control-release-button"
import { UpdateConversationAssignee } from "../conversations/components/update-conversation-assignee"
import { ConversationAction } from "../conversations/conversation-action"
import { isConversationActive } from "../conversations/utils/bot-state"
import { findContactInboxByChannel } from "../conversations/utils/contact-inbox"
import { useOutboundCallMode } from "../integration-whatsapp/calling/voip/use-outbound-call-mode"
import { WhatsappVoipCallButton } from "../integration-whatsapp/calling/voip/whatsapp-voip-call-button"
import { useOptionalWhatsappVoipCallContext } from "../integration-whatsapp/calling/voip/whatsapp-voip-call-context"
import { AiTurnStatusChip } from "../messages/components/ai-turn-status-indicator"
import { BotStatusIcon } from "../messages/components/bot-status-icon"

/**
 * `onBack` and `onOpenContact` are supplied only by the mobile inbox layout,
 * where the conversation list and the contact panel are separate views rather
 * than adjacent columns. On desktop both are omitted and nothing extra renders.
 */
export default function MessageHead({
  isContactPanelOpen,
  onBack,
  onOpenContact,
  onToggleContactPanel,
}: {
  isContactPanelOpen?: boolean
  onBack?: () => void
  onOpenContact?: () => void
  onToggleContactPanel?: () => void
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()

  const {
    conversations,
    activeConversationId,
    setAssignee,
    updateConversation,
  } = useChatStore((state) => state)

  const activeConversation = conversations.find(
    (c) => c.id === activeConversationId,
  )

  const voipCallContext = useOptionalWhatsappVoipCallContext()

  // Resolves in the background — never blocks this header's own render (the
  // VoIP call button below renders synchronously from data already in
  // scope). The query only decides what a CLICK on the VoIP button does — if
  // it is still pending when clicked, the `preparing` phase absorbs the wait.
  const outboundCallMode = useOutboundCallMode(
    workspaceId,
    activeConversation?.id,
    undefined,
    { enabled: Boolean(voipCallContext) },
  )

  // Whether this conversation has a WhatsApp contact inbox at all — the
  // VoIP call button renders for every WhatsApp conversation regardless of
  // whether `outboundCallMode` has resolved yet.
  const whatsappContactInbox = findContactInboxByChannel(
    activeConversation,
    channelTypes.enum.whatsapp,
  )

  const { execute: enableBot, isExecuting: isEnablingBot } = useAction(
    enableBotAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (activeConversation) {
          updateConversation(activeConversation.id, {
            botEnabled: true,
            botResumeAt: null,
          })
          queryClient.invalidateQueries({
            queryKey: orpc.aiPauseAPIs.getConversationState.queryOptions({
              input: {
                workspaceId,
                conversationId: activeConversation.id,
              },
            }).queryKey,
          })
          queryClient.invalidateQueries({
            queryKey: orpc.aiPauseAPIs.getLatestDraft.queryOptions({
              input: {
                workspaceId,
                conversationId: activeConversation.id,
              },
            }).queryKey,
          })
        }
        if (data?.hasUnrepliedCustomerMessage === false) {
          toast.info(t("aiPause.menu.noUnrepliedCustomerMessage"))
        }
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  return (
    activeConversation && (
      <div className="flex shrink-0 items-center gap-2 border-b px-3 pb-3">
        {onBack && (
          <Button
            aria-label={t("actions.back")}
            className="shrink-0"
            onClick={onBack}
            size="icon"
            variant="ghost"
          >
            <ArrowLeftIcon className="rtl:rotate-180" />
          </Button>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium text-semibold">
              {contactDisplayName(activeConversation?.contact)}
            </span>
            <BotStatusIcon
              className="size-4"
              conversation={activeConversation}
              interactive
              isEnablingBot={isEnablingBot}
              onEnableBot={() => {
                enableBot({ ids: [activeConversation.id] })
              }}
              workspaceId={workspaceId}
            />
          </div>
          <UpdateConversationAssignee
            conversation={activeConversation}
            onChange={setAssignee}
          />
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5">
            <AiPauseBadge
              conversationId={activeConversation.id}
              workspaceId={workspaceId}
            />
            <AiTurnStatusChip conversationId={activeConversation.id} />
          </div>
        </div>
        {whatsappContactInbox && (
          <WhatsappVoipCallButton
            contactInboxId={whatsappContactInbox.id}
            contactName={contactDisplayName(activeConversation?.contact)}
            conversationId={activeConversation.id}
            outboundCallMode={outboundCallMode.data}
          />
        )}
        <ThreadControlReleaseButton conversation={activeConversation} />
        {!isConversationActive(activeConversation) && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label={t("actions.transferConversationToBot")}
                  disabled={isEnablingBot}
                  onClick={() => {
                    enableBot({ ids: [activeConversation.id] })
                  }}
                  variant="ghost"
                >
                  <BotIcon />
                </Button>
              }
            />
            <TooltipContent>
              <p>{t("actions.transferConversationToBot")}</p>
            </TooltipContent>
          </Tooltip>
        )}
        {onOpenContact && (
          <Button
            aria-label={t("fields.contact.label")}
            className="shrink-0"
            onClick={onOpenContact}
            size="icon"
            variant="ghost"
          >
            <UserRoundIcon />
          </Button>
        )}
        <ThreadControlPassButton conversation={activeConversation} />
        <ConversationAction
          conversation={activeConversation}
          isContactPanelOpen={isContactPanelOpen}
          onToggleContactPanel={onToggleContactPanel}
        />
      </div>
    )
  )
}
