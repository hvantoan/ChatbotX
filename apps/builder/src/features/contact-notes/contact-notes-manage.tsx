import type { ContactNoteModel } from "@inboxos.io/database/types"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@inboxos.io/ui/components/ui/collapsible"
import { Label } from "@inboxos.io/ui/components/ui/label"
import { ChevronDownIcon, PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { z } from "zod"
import { useWorkspaceId } from "@/hooks/routing"
import { useChatStore } from "../chat/store/chat-store-provider"
import type { ContactResource } from "../contacts/schema/resource"
import { AddContactForm } from "./add-contact-note-form"
import { ContactNoteList } from "./contact-notes-list"
import { DeleteContactNoteDialog } from "./delete-contact-note-dialog"
import { EditContactForm } from "./edit-contact-note-form"
import type { ContactNoteResource } from "./schema/resource"

const contactNoteModes = z.enum(["list", "add", "edit", "delete"])
type ContactNoteMode = z.infer<typeof contactNoteModes>

export function ContactNotesManage({
  contactNotes,
  onNotesChange,
}: {
  contactNotes: ContactNoteResource[]
  onNotesChange?: (notes: ContactNoteResource[]) => void
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()

  const [mode, setMode] = useState<ContactNoteMode>(contactNoteModes.enum.list)
  const [isOpen, setIsOpen] = useState(true)

  const { activeConversationId, conversations } = useChatStore((state) => state)
  const [allContactNotes, setAllContactNotes] =
    useState<ContactNoteResource[]>(contactNotes)
  const [contact, setContact] = useState<ContactResource | null>(null)
  const [contactNote, setContactNote] = useState<ContactNoteResource | null>(
    null,
  )

  useEffect(() => {
    setAllContactNotes(contactNotes)
    setMode(contactNoteModes.enum.list)
  }, [contactNotes])

  useEffect(() => {
    if (activeConversationId) {
      const conversation = conversations.find(
        (item) => item.id === activeConversationId,
      )

      if (conversation?.contact) {
        setContact(conversation.contact)
      } else {
        setContact(null)
      }
    } else {
      setContact(null)
    }
  }, [activeConversationId, conversations])

  const updateNotes = (notes: ContactNoteResource[]) => {
    setAllContactNotes(notes)
    onNotesChange?.(notes)
  }

  const resetAction = () => {
    setMode(contactNoteModes.enum.list)
  }

  return (
    <Collapsible
      className="flex w-full flex-col border-t pt-1"
      onOpenChange={setIsOpen}
      open={isOpen}
    >
      <div className="flex w-full items-center gap-1">
        <CollapsibleTrigger className="flex flex-1 cursor-pointer items-center justify-between gap-2 rounded-none p-2 font-medium text-sm transition-colors hover:bg-muted/50">
          <Label className="cursor-pointer font-medium text-sm">
            {t("fields.notes.label")} ({allContactNotes.length})
          </Label>
          <ChevronDownIcon
            className={`size-4 shrink-0 text-muted-foreground transition-transform duration-150 ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        </CollapsibleTrigger>
        <Button
          aria-label={t("actions.addFeature", {
            feature: t("fields.notes.label"),
          })}
          className="size-8 shrink-0"
          onClick={() => {
            setIsOpen(true)
            setMode(contactNoteModes.enum.add)
          }}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PlusIcon />
        </Button>
      </div>

      <CollapsibleContent className="pb-2">
        {mode === contactNoteModes.enum.add && (
          <AddContactForm
            contactId={contact?.id}
            onCancel={() => setMode(contactNoteModes.enum.list)}
            onSuccess={(value: ContactNoteModel) => {
              updateNotes([value, ...allContactNotes])
              resetAction()
            }}
            workspaceId={workspaceId}
          />
        )}
        {contactNote && contact && mode === contactNoteModes.enum.edit && (
          <EditContactForm
            contactId={contact.id}
            contactNote={contactNote}
            onCancel={() => setMode(contactNoteModes.enum.list)}
            onSuccess={(value: ContactNoteResource) => {
              updateNotes(
                allContactNotes.map((note) =>
                  note.id === value.id ? value : (note as ContactNoteResource),
                ),
              )
              resetAction()
            }}
            workspaceId={workspaceId}
          />
        )}
        {mode === contactNoteModes.enum.delete && contact && contactNote && (
          <DeleteContactNoteDialog
            contactId={contact.id}
            contactNoteId={contactNote.id}
            onCancel={() => setMode(contactNoteModes.enum.list)}
            onOpenChange={(isDialogOpen) => {
              if (!isDialogOpen) {
                setContactNote(null)
              }
            }}
            onSuccess={() => {
              updateNotes(
                allContactNotes.filter(
                  (note) => note.id !== (contactNote?.id ?? ""),
                ),
              )
              resetAction()
            }}
            open={Boolean(contactNote)}
            workspaceId={workspaceId}
          />
        )}
        {mode === contactNoteModes.enum.list && (
          <ContactNoteList
            allContactNotes={allContactNotes}
            onDelete={(value: ContactNoteModel) => {
              setContactNote(value)
              setMode(contactNoteModes.enum.delete)
            }}
            onEdit={(value: ContactNoteModel) => {
              setContactNote(value)
              setMode(contactNoteModes.enum.edit)
            }}
          />
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
