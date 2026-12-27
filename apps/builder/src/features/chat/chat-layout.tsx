"use client"

import type { ConversationAttributes } from "@inboxos.io/database/partials"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  usePanelRef,
} from "@inboxos.io/ui/components/ui/resizable"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@inboxos.io/ui/components/ui/sheet"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { useIsMobileState } from "@inboxos.io/ui/hooks/use-mobile"
import { Loader2Icon, PanelRightOpenIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useRef, useState } from "react"
import { AiKillSwitchBanner } from "@/features/ai-pause/components/ai-kill-switch-banner"
import { SendQueueRunner } from "@/features/messages/components/send-queue-runner"
import { useConversationIdParam } from "../conversations/hooks/use-conversation-id-param"
import type { ConversationResource } from "../conversations/schema/resource"
import { useCallPlaybackStore } from "../messages/store/call-playback-store"
import {
  ContactDetailPane,
  ConversationListPane,
  MessageThreadPane,
  type PaneState,
} from "./chat-panes"
import { ChatRealtime } from "./chat-realtime"
import { useChatStore } from "./store/chat-store-provider"

const CONTACT_PANEL_COLLAPSED_STORAGE_KEY =
  "inboxos:inbox-contact-panel-collapsed"
const PANEL_TOGGLE_ANIMATION_MS = 320

type ChatLayoutProps = {
  canViewEmailAndPhone?: boolean
  /** Owner/admin: may read the AI kill switch and turn it off (CB-71 R4). */
  canManageAiPause?: boolean
  workspaceId: string
  layout?: [number, number, number]
}

export const ChatLayout = (props: ChatLayoutProps) => {
  const t = useTranslations()
  const {
    canViewEmailAndPhone = true,
    canManageAiPause = false,
    workspaceId,
    layout = [25, 50, 25],
  } = props

  const {
    conversations,
    isFirstLoadConversation,
    isLoadingConversation,
    isBootstrappingUrlConversation,
    activeConversationId,
    setActiveConversationId,
  } = useChatStore((state) => state)

  const [activeConversation, setActiveConversation] =
    useState<ConversationResource | null>(null)
  // The mobile contact sheet is bound to the conversation it was opened for:
  // selecting a different thread closes it, while realtime `conversations`
  // churn can never close it.
  const [contactSheetConversationId, setContactSheetConversationId] = useState<
    string | null
  >(null)
  if (
    contactSheetConversationId !== null &&
    contactSheetConversationId !== activeConversationId
  ) {
    // Reset during render (not in an effect) so returning to the original
    // thread later does not reopen a sheet the user never reopened.
    setContactSheetConversationId(null)
  }
  const isContactSheetOpen =
    contactSheetConversationId !== null &&
    contactSheetConversationId === activeConversationId
  const conversationIdParam = useConversationIdParam()

  // The shared call-recording `<audio>` element (`callPlaybackStore`) is a
  // module singleton with no lifecycle of its own — nothing else stops it
  // when the inbox unmounts or the route changes, so a playing recording
  // would otherwise keep audible after the user navigates away entirely.
  useEffect(
    () => () => {
      useCallPlaybackStore.getState().reset()
    },
    [],
  )

  // The inbox mounts three heavy, self-fetching panes. Choosing the layout in
  // CSS would mount all of them in both arrangements, so the choice is made in
  // JS — and rendering waits for the first measurement rather than guessing
  // desktop and remounting everything a frame later.
  const isMobile = useIsMobileState()
  const contactPanelRef = usePanelRef()
  const [isContactPanelCollapsed, setIsContactPanelCollapsed] = useState(false)
  const [isAnimatingContactPanel, setIsAnimatingContactPanel] = useState(false)
  const panelAnimationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )

  useEffect(
    () => () => {
      if (panelAnimationTimerRef.current) {
        clearTimeout(panelAnimationTimerRef.current)
      }
    },
    [],
  )

  useEffect(() => {
    if (isMobile !== false) {
      return
    }
    try {
      const savedCollapsed =
        window.localStorage.getItem(CONTACT_PANEL_COLLAPSED_STORAGE_KEY) ===
        "true"
      if (savedCollapsed) {
        contactPanelRef.current?.collapse()
        setIsContactPanelCollapsed(true)
      }
    } catch {
      return
    }
  }, [isMobile, contactPanelRef])

  const handleToggleContactPanel = useCallback(() => {
    const panel = contactPanelRef.current
    if (!panel) {
      return
    }
    if (panelAnimationTimerRef.current) {
      clearTimeout(panelAnimationTimerRef.current)
    }
    setIsAnimatingContactPanel(true)
    if (panel.isCollapsed()) {
      panel.expand()
    } else {
      panel.collapse()
    }
    panelAnimationTimerRef.current = setTimeout(() => {
      setIsAnimatingContactPanel(false)
      panelAnimationTimerRef.current = null
    }, PANEL_TOGGLE_ANIMATION_MS)
  }, [contactPanelRef])

  const handleContactPanelResize = useCallback(
    (panelSize: { asPercentage: number }) => {
      const nextCollapsed = panelSize.asPercentage === 0
      setIsContactPanelCollapsed(nextCollapsed)
      try {
        window.localStorage.setItem(
          CONTACT_PANEL_COLLAPSED_STORAGE_KEY,
          String(nextCollapsed),
        )
      } catch {
        return
      }
    },
    [],
  )

  const isResolvingConversation =
    (isFirstLoadConversation && isLoadingConversation) ||
    isBootstrappingUrlConversation
  const shouldShowEmptyState = !(
    activeConversation ||
    isFirstLoadConversation ||
    isBootstrappingUrlConversation
  )

  useEffect(() => {
    const selectedConversation = conversations.find(
      (c) => c.id === activeConversationId,
    )
    if (selectedConversation) {
      setActiveConversation({
        ...selectedConversation,
        additionalAttributes:
          selectedConversation.additionalAttributes as ConversationAttributes,
      })
    } else {
      setActiveConversation(null)
    }
  }, [activeConversationId, conversations])

  const paneState: PaneState = {
    activeConversation,
    isResolvingConversation,
    shouldShowEmptyState,
  }

  return (
    <>
      {/*
        Kept outside the panes: on mobile the message pane unmounts whenever the
        user goes back to the list, and the realtime socket must not go with it.
      */}
      <ChatRealtime />
      <SendQueueRunner />
      {/*
        Workspace-wide, above the panes: the AI being stopped applies to every
        conversation, so it is shown once and never hidden behind the thread.
      */}
      <AiKillSwitchBanner
        canManage={canManageAiPause}
        conversationId={activeConversationId}
        workspaceId={workspaceId}
      />
      {/*
        The VoIP provider (single `useWhatsappVoipCall` peer/hook instance),
        the call panel and `WhatsappCallInfoSheet` now
        mount once at the workspace layout level, gated by
        `callingEnabled`/`callHistoryEnabled` — see
        `components/workspace-realtime-shell.tsx`. Every consumer here
        (`ConversationListPane`'s rows render their own Answer/Reject
        buttons) still reaches the same context because this pane tree is
        rendered inside that shell's `{children}`.
      */}
      {isMobile === undefined && (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Loader2Icon className="animate-spin" />
        </div>
      )}
      {isMobile === true && (
        // Fills the height `FullBleed` derives from the shell rather than
        // naming a viewport unit of its own — see the desktop group below.
        <div className="flex min-h-0 flex-1 flex-col">
          {activeConversationId ? (
            <MessageThreadPane
              {...paneState}
              onBack={() => {
                conversationIdParam.clear()
                setActiveConversationId(null)
              }}
              onOpenContact={() =>
                setContactSheetConversationId(activeConversationId ?? null)
              }
              workspaceId={workspaceId}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden">
              <ConversationListPane
                canViewEmailAndPhone={canViewEmailAndPhone}
                workspaceId={workspaceId}
              />
            </div>
          )}

          <Sheet
            onOpenChange={(open) =>
              setContactSheetConversationId(
                open ? (activeConversationId ?? null) : null,
              )
            }
            open={isContactSheetOpen}
          >
            <SheetContent
              className="w-[85vw] overflow-y-auto px-4 py-3 sm:max-w-sm"
              side="right"
            >
              <SheetHeader className="sr-only">
                <SheetTitle>{t("fields.contact.label")}</SheetTitle>
                <SheetDescription>
                  {t("messages.selectConversationContactDescription")}
                </SheetDescription>
              </SheetHeader>
              <ContactDetailPane {...paneState} workspaceId={workspaceId} />
            </SheetContent>
          </Sheet>
        </div>
      )}
      {isMobile === false && (
        <div className="relative flex min-h-0 flex-1 items-stretch overflow-hidden">
          <ResizablePanelGroup className="min-h-0 flex-1 items-stretch">
            <ResizablePanel
              defaultSize={`${layout[0] ?? 25}%`}
              maxSize={"30%"}
              minSize={"20%"}
            >
              <ConversationListPane
                canViewEmailAndPhone={canViewEmailAndPhone}
                workspaceId={workspaceId}
              />
            </ResizablePanel>

            <ResizableHandle withHandle />

            <ResizablePanel
              className={
                isAnimatingContactPanel
                  ? "pt-3 transition-[flex-grow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                  : "pt-3"
              }
              defaultSize={`${layout[1] ?? 50}%`}
            >
              <MessageThreadPane
                {...paneState}
                isContactPanelOpen={!isContactPanelCollapsed}
                onToggleContactPanel={handleToggleContactPanel}
                workspaceId={workspaceId}
              />
            </ResizablePanel>

            <ResizableHandle
              className={
                isContactPanelCollapsed
                  ? "pointer-events-none opacity-0 transition-opacity duration-200 ease-out motion-reduce:transition-none"
                  : "opacity-100 transition-opacity duration-200 ease-out motion-reduce:transition-none"
              }
              withHandle
            />

            <ResizablePanel
              className={[
                "h-full min-h-0 overflow-hidden",
                isAnimatingContactPanel
                  ? "transition-[flex-grow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                  : "",
              ].join(" ")}
              collapsedSize="0%"
              collapsible
              defaultSize={`${layout[2] ?? 25}%`}
              maxSize={"30%"}
              minSize={"20%"}
              onResize={handleContactPanelResize}
              panelRef={contactPanelRef}
            >
              <div
                className={[
                  "scrollbar-thin-autohide h-full min-h-0 overflow-y-auto overflow-x-hidden px-2.5 py-2 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                  isContactPanelCollapsed
                    ? "pointer-events-none opacity-0 ltr:translate-x-3 rtl:-translate-x-3"
                    : "translate-x-0 opacity-100",
                ].join(" ")}
              >
                <ContactDetailPane {...paneState} workspaceId={workspaceId} />
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-expanded={!isContactPanelCollapsed}
                  aria-hidden={!isContactPanelCollapsed}
                  aria-label={t("messages.showContactPanel")}
                  className={[
                    "absolute end-0 top-1/2 z-20 h-11 w-6 -translate-y-1/2 rounded-s-md rounded-e-none border border-e-0 bg-background/95 p-0 text-muted-foreground transition-[width,transform,opacity,background-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:w-7 hover:bg-muted hover:text-foreground motion-reduce:transition-none",
                    isContactPanelCollapsed
                      ? "translate-x-0 opacity-100 delay-150"
                      : "pointer-events-none opacity-0 ltr:translate-x-full rtl:-translate-x-full",
                  ].join(" ")}
                  onClick={handleToggleContactPanel}
                  size="icon"
                  tabIndex={isContactPanelCollapsed ? 0 : -1}
                  type="button"
                  variant="ghost"
                >
                  <PanelRightOpenIcon className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent side="left">
              <p>{t("messages.showContactPanel")}</p>
            </TooltipContent>
          </Tooltip>
        </div>
      )}
    </>
  )
}
