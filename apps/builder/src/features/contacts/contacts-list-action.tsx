"use client"

import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@inboxos.io/ui/components/ui/dropdown-menu"
import { isContactScanChannel } from "@inboxos.io/utils/channel"
import type { Table } from "@tanstack/react-table"
import {
  ArchiveIcon,
  BotIcon,
  CloudDownloadIcon,
  CloudUploadIcon,
  Layers2Icon,
  ListIcon,
  MessageCirclePlusIcon,
  OctagonXIcon,
  SaveIcon,
  SaveOffIcon,
  TagIcon,
  UserIcon,
  UserRoundXIcon,
  UserSearchIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { Fragment } from "react"
import { useInboxList } from "@/features/inboxes/provider/inbox-hook"
import ArchiveConversationDialog from "../conversations/components/archive-conversation"
import AssignConversationDialog from "../conversations/components/assign-conversation-dialog"
import DisableBotDialog from "../conversations/components/disable-bot-dialog"
import EnableBotDialog from "../conversations/components/enable-bot-dialog"
import AddContactSequenceDialog from "./components/add-contact-sequence-dialog"
import AddContactTagDialog from "./components/add-contact-tag-dialog"
import AddContactCustomFieldDialog from "./components/add-custom-field-dialog"
import ClearContactCustomFieldDialog from "./components/delete-contact-custom-field"
import DeleteContactDialog from "./components/remove-contact-dialog"
import RemoveContactSequenceDialog from "./components/remove-contact-sequence-dialog"
import RemoveContactTagDialog from "./components/remove-contact-tag-dialog"
import { ExportContactDialog } from "./export-contact-dialog"
import { useInvalidateContacts } from "./hooks/use-contacts"
import type { ExportContactsFilter } from "./schema/action"
import type { ContactTableRow } from "./schema/query"

type ContactListActionProps = {
  workspaceId: string
  table: Table<ContactTableRow>
  filter?: ExportContactsFilter
  disabled?: boolean
  selectedContactIds?: string[]
  selectedConversationIds?: string[]
  exportAll?: boolean
  selectionPending?: boolean
  onSelectionReset?: () => void
}

export function ContactListAction({
  workspaceId,
  table,
  filter,
  disabled = false,
  selectedContactIds,
  selectedConversationIds,
  exportAll,
  selectionPending = false,
  onSelectionReset,
}: ContactListActionProps) {
  const t = useTranslations()
  const invalidateContacts = useInvalidateContacts()

  const rows = table.getFilteredSelectedRowModel().rows
  const contactIds = selectedContactIds ?? rows.map((r) => r.id)
  const conversationIds =
    selectedConversationIds ??
    (rows
      .map((r) => r.original.conversation?.id || null)
      .filter(Boolean) as string[])
  const exportAllSelected = exportAll ?? table.getIsAllPageRowsSelected()
  const actionsDisabled =
    disabled || selectionPending || contactIds.length === 0
  const conversationActionsDisabled =
    disabled || selectionPending || conversationIds.length === 0
  const selectionKey = `${contactIds.join(",")}|${conversationIds.join(",")}|${exportAllSelected}`
  const handleMutationSuccess = () => {
    table.resetRowSelection()
    onSelectionReset?.()
    invalidateContacts()
  }

  const inboxes = useInboxList()
  const hasContactScanInbox = inboxes.some((inbox) =>
    isContactScanChannel(inbox.channel),
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button disabled={disabled} variant="outline">
            <ListIcon />
            {t("actions.actions")}
          </Button>
        }
      />
      <DropdownMenuContent className="w-56">
        <Fragment key={selectionKey}>
          <AssignConversationDialog
            contactIds={contactIds}
            onSuccess={handleMutationSuccess}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <MessageCirclePlusIcon />
                {t("actions.assign")}
              </DropdownMenuItem>
            }
          />

          <AddContactTagDialog
            ids={contactIds}
            onSuccess={handleMutationSuccess}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <TagIcon />
                {t("actions.addTag")}
              </DropdownMenuItem>
            }
          />

          <AddContactSequenceDialog
            ids={contactIds}
            onSuccess={handleMutationSuccess}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <Layers2Icon />
                {t("actions.addSequence")}
              </DropdownMenuItem>
            }
          />

          <AddContactCustomFieldDialog
            ids={contactIds}
            onSuccess={handleMutationSuccess}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <SaveIcon />
                {t("actions.setCustomField")}
              </DropdownMenuItem>
            }
          />

          <DeleteContactDialog
            ids={contactIds}
            onSuccess={handleMutationSuccess}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <UserRoundXIcon className="text-destructive" />
                {t("actions.delete")}
              </DropdownMenuItem>
            }
          />

          <ExportContactDialog
            contactIds={contactIds}
            exportAll={exportAllSelected}
            filter={filter}
            trigger={
              <DropdownMenuItem
                closeOnClick={false}
                disabled={actionsDisabled}
                onClick={(e) => e.preventDefault()}
              >
                <CloudDownloadIcon />
                {t("actions.export")}
              </DropdownMenuItem>
            }
            workspaceId={workspaceId}
          />
        </Fragment>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="px-3 py-2">
            <CloudUploadIcon />
            {t("actions.import")}
          </DropdownMenuSubTrigger>

          <DropdownMenuPortal>
            <DropdownMenuSubContent className="w-56">
              <DropdownMenuItem
                render={
                  <Link href={`/space/${workspaceId}/contacts/import`}>
                    <CloudUploadIcon />
                    {t("contactScan.menu.importFromFile")}
                  </Link>
                }
              />

              {hasContactScanInbox && (
                <DropdownMenuItem
                  render={
                    <Link href={`/space/${workspaceId}/contacts/scan`}>
                      <UserSearchIcon />
                      {t("contactScan.menu.automaticScan")}
                    </Link>
                  }
                />
              )}
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="px-3 py-2">
            <ListIcon />
            {t("actions.more")}
          </DropdownMenuSubTrigger>

          <DropdownMenuPortal>
            <DropdownMenuSubContent className="w-56">
              <Fragment key={selectionKey}>
                <RemoveContactTagDialog
                  ids={contactIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={actionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <OctagonXIcon />
                      {t("actions.removeTag")}
                    </DropdownMenuItem>
                  }
                />

                <RemoveContactSequenceDialog
                  ids={contactIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={actionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <Layers2Icon />
                      {t("actions.removeSequence")}
                    </DropdownMenuItem>
                  }
                />

                <ClearContactCustomFieldDialog
                  ids={contactIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={actionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <SaveOffIcon />
                      {t("actions.clearCustomField")}
                    </DropdownMenuItem>
                  }
                />

                <DisableBotDialog
                  ids={conversationIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={conversationActionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <UserIcon />
                      {t("actions.disableBot")}
                    </DropdownMenuItem>
                  }
                />

                <EnableBotDialog
                  ids={conversationIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={conversationActionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <BotIcon />
                      {t("actions.enableBot")}
                    </DropdownMenuItem>
                  }
                />

                <ArchiveConversationDialog
                  ids={conversationIds}
                  onSuccess={handleMutationSuccess}
                  trigger={
                    <DropdownMenuItem
                      closeOnClick={false}
                      disabled={conversationActionsDisabled}
                      onClick={(e) => e.preventDefault()}
                    >
                      <ArchiveIcon />
                      {t("actions.archiveConversation")}
                    </DropdownMenuItem>
                  }
                />
              </Fragment>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
