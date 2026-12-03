"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import { Input } from "@inboxos.io/ui/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@inboxos.io/ui/components/ui/sheet"
import { MessageSquarePlusIcon, SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { MasterAgentSessionList } from "./master-agent-session-list"

const SEARCH_DEBOUNCE_MS = 250

/** The public schema rejects a longer keyword; clamping here keeps the list
 * from going blank on a long paste instead of explaining anything. */
const MAX_QUERY_LENGTH = 200

/**
 * The chat history, off the panel body: the popup stays a chat, and sessions
 * open here. Choosing one (or starting a new one) closes the sheet so the
 * conversation is visible immediately.
 */
export function MasterAgentHistorySheet({
  workspaceId,
  activeSessionId,
  open,
  onOpenChange,
  onSelect,
  onNewSession,
}: {
  workspaceId: string
  activeSessionId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (sessionId: string) => void
  onNewSession: () => void
}) {
  const t = useTranslations("masterAgent")
  const [search, setSearch] = useState("")
  const [q, setQ] = useState("")

  // One request per pause, not per keystroke: every search runs a group-level
  // scan over the caller's messages.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader className="flex-row items-center gap-2 pe-12">
          <SheetTitle className="flex-1">{t("sessions.title")}</SheetTitle>
          <Button
            onClick={() => {
              onNewSession()
              onOpenChange(false)
            }}
            size="sm"
            type="button"
          >
            <MessageSquarePlusIcon data-icon="inline-start" />
            {t("sessions.new")}
          </Button>
        </SheetHeader>

        <div className="px-4">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("sessions.search")}
              className="ps-9"
              maxLength={MAX_QUERY_LENGTH}
              onChange={(event) =>
                setSearch(event.target.value.slice(0, MAX_QUERY_LENGTH))
              }
              placeholder={t("sessions.searchPlaceholder")}
              type="search"
              value={search}
            />
          </div>
          <SheetDescription className="mt-2">
            {t("sessions.description")}
          </SheetDescription>
        </div>

        <MasterAgentSessionList
          activeSessionId={activeSessionId}
          key={q}
          onSelect={(sessionId) => {
            onSelect(sessionId)
            onOpenChange(false)
          }}
          q={q}
          workspaceId={workspaceId}
        />
      </SheetContent>
    </Sheet>
  )
}
