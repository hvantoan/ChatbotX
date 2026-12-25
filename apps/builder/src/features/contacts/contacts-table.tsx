"use client"

import type { ChannelType } from "@inboxos.io/database/partials"
import { DataTable } from "@inboxos.io/ui/components/data-table/data-table"
import { DataTableColumnHeader } from "@inboxos.io/ui/components/data-table/data-table-column-header"
import { DataTableSkeleton } from "@inboxos.io/ui/components/data-table/data-table-skeleton"
import { DataTableToolbar } from "@inboxos.io/ui/components/data-table/data-table-toolbar"
import { Button } from "@inboxos.io/ui/components/ui/button"
import { Checkbox } from "@inboxos.io/ui/components/ui/checkbox"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@inboxos.io/ui/components/ui/tooltip"
import { useDataTable } from "@inboxos.io/ui/hooks/use-data-table"
import type { ColumnDef, Row } from "@tanstack/react-table"
import { format, formatDistanceToNow } from "date-fns"
import { useSearchParams } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { getSelectedCount } from "@/features/common/hooks/use-stats-selection"
import {
  type ContactFilterCriteria,
  ContactListFilterButton,
  ContactListFilterPanel,
  useContactFilterQueryState,
} from "@/features/contact-filter"
import { EMAIL_PHONE_RESTRICTED_FILTER_FIELDS } from "@/features/contact-filter/lib/restricted-fields"
import { getUserName } from "../users/schema/resource"
import { ContactNameCell } from "./components/contact-name-cell"
import { CONTACTS_DEFAULT_PER_PAGE } from "./constants"
import { ContactListAction } from "./contacts-list-action"
import { useContacts, useContactsSelection } from "./hooks/use-contacts"
import { getContactsListInput } from "./lib/contact-list-input"
import type { ExportContactsFilter } from "./schema/action"
import type { ContactTableRow } from "./schema/query"
import { getLatestContactLastReadAt } from "./utils"

/**
 * One contact rendered as a card, for the narrow-viewport view of the table.
 *
 * Only the fields worth a phone's width survive: identity, who owns the
 * conversation, and when the contact arrived. Source and last-read stay in the
 * table, which takes over from `md` up. Every label is a key the table columns
 * already use, so the card adds no translation surface.
 */
function ContactCard({
  row,
  workspaceId,
  selected,
  onSelectedChange,
}: {
  row: Row<ContactTableRow>
  workspaceId: string
  selected: boolean
  onSelectedChange: (selected: boolean) => void
}) {
  const t = useTranslations()
  const contact = row.original

  return (
    <div className="flex items-start gap-3 rounded-md border p-3">
      <Checkbox
        aria-label={t("actions.selectRow")}
        checked={selected}
        className="mt-1 shrink-0"
        onCheckedChange={(value) => onSelectedChange(Boolean(value))}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <ContactNameCell contact={contact} workspaceId={workspaceId} />
        <dl className="flex flex-col gap-1 text-muted-foreground text-xs">
          <div className="flex items-baseline justify-between gap-3">
            <dt>{t("fields.assignee.label")}</dt>
            <dd className="truncate text-foreground">
              {getUserName(
                contact.conversation?.assignedUser,
                t("assignAdmin.unAssigned"),
              )}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt>{t("fields.createdAt.label")}</dt>
            <dd className="text-foreground">
              {format(contact.createdAt, "yyyy/MM/dd")}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  )
}

type ContactsTableProps = {
  canViewEmailAndPhone?: boolean
  workspaceId: string
}

export function ContactsTable({
  canViewEmailAndPhone = true,
  workspaceId,
}: ContactsTableProps) {
  const t = useTranslations()
  const formatter = useFormatter()
  const searchParams = useSearchParams()
  const searchParamsKey = searchParams.toString()
  const {
    filter: contactFilter,
    setFilter: setContactFilter,
    isActive: isContactFilterActive,
  } = useContactFilterQueryState()
  // The URL page the user was on when the filter last changed. Until the
  // throttled `?page=` reset lands, that stale page is forced to 1 so the new
  // filter never fetches (or renders) an out-of-range page.
  const [filterChangedOnPage, setFilterChangedOnPage] = useState<number | null>(
    null,
  )
  const [showContactFilterPanel, setShowContactFilterPanel] = useState(
    isContactFilterActive,
  )
  const [selectAllMatching, setSelectAllMatching] = useState(false)
  const [excludedIds, setExcludedIds] = useState<ReadonlySet<string>>(new Set())
  const excludedFilterFields = useMemo(
    () =>
      canViewEmailAndPhone ? [] : [...EMAIL_PHONE_RESTRICTED_FILTER_FIELDS],
    [canViewEmailAndPhone],
  )

  const searchParamsRecord = useMemo(
    () => Object.fromEntries(new URLSearchParams(searchParamsKey).entries()),
    [searchParamsKey],
  )
  const urlListInput = useMemo(
    () => getContactsListInput(workspaceId, searchParamsRecord, contactFilter),
    [contactFilter, searchParamsRecord, workspaceId],
  )
  if (
    filterChangedOnPage !== null &&
    urlListInput.page !== filterChangedOnPage
  ) {
    setFilterChangedOnPage(null)
  }
  const listContactsInput =
    urlListInput.page === filterChangedOnPage
      ? { ...urlListInput, page: 1 }
      : urlListInput
  const keyword = listContactsInput.keyword
  const contactsQuery = useContacts(listContactsInput)
  const selectionQuery = useContactsSelection(
    {
      workspaceId,
      keyword: listContactsInput.keyword,
      contactFilter: listContactsInput.contactFilter,
    },
    selectAllMatching,
  )
  const allMatchingIdSet = useMemo(
    () => new Set((selectionQuery.data?.data ?? []).map((row) => row.id)),
    [selectionQuery.data],
  )
  const contactsResponse = contactsQuery.data
  const tableData = contactsResponse?.data ?? []
  const tablePageCount = contactsResponse?.pageCount ?? 0
  const tableTotalCount = contactsResponse?.totalCount ?? 0
  const tableTotalCountCapped = contactsResponse?.totalCountCapped ?? false
  const canSelectAllMatching = !tableTotalCountCapped

  useEffect(() => {
    if (isContactFilterActive) {
      setShowContactFilterPanel(true)
    }
  }, [isContactFilterActive])

  const exportFilter = useMemo<ExportContactsFilter>(
    () => ({ keyword, contactFilter: listContactsInput.contactFilter }),
    [keyword, listContactsInput.contactFilter],
  )
  const totalCountDisplay = formatter.number(tableTotalCount)
  const totalCountLabel = tableTotalCountCapped
    ? t("contacts.countCapped", { count: totalCountDisplay })
    : t("contacts.countExact", { count: totalCountDisplay })

  const isRowSelected = useCallback(
    (row: Row<ContactTableRow>) =>
      selectAllMatching
        ? allMatchingIdSet.has(row.id) && !excludedIds.has(row.id)
        : row.getIsSelected(),
    [allMatchingIdSet, excludedIds, selectAllMatching],
  )
  const handleRowSelectionChange = useCallback(
    (row: Row<ContactTableRow>, selected: boolean) => {
      if (!selectAllMatching) {
        row.toggleSelected(selected)
        return
      }
      if (!allMatchingIdSet.has(row.id)) {
        return
      }
      setExcludedIds((current) => {
        const next = new Set(current)
        if (selected) {
          next.delete(row.id)
        } else {
          next.add(row.id)
        }
        return next
      })
    },
    [allMatchingIdSet, selectAllMatching],
  )

  const columns = useMemo<ColumnDef<ContactTableRow>[]>(
    () => [
      {
        id: "select",
        header: ({ table: innerTable }) => {
          const pageSelected = innerTable.getIsAllPageRowsSelected()
          const somePageSelected = innerTable.getIsSomePageRowsSelected()
          return (
            <Checkbox
              aria-label={t("actions.selectAll")}
              checked={
                selectAllMatching ? excludedIds.size === 0 : pageSelected
              }
              indeterminate={
                selectAllMatching ? excludedIds.size > 0 : somePageSelected
              }
              onCheckedChange={(value) => {
                if (selectAllMatching) {
                  if (value) {
                    setExcludedIds(new Set())
                  } else {
                    setSelectAllMatching(false)
                    setExcludedIds(new Set())
                    innerTable.resetRowSelection()
                  }
                  return
                }
                if (value && canSelectAllMatching) {
                  setSelectAllMatching(true)
                  setExcludedIds(new Set())
                  innerTable.resetRowSelection()
                  return
                }
                innerTable.toggleAllPageRowsSelected(Boolean(value))
              }}
            />
          )
        },
        cell: ({ row }) => (
          <Checkbox
            aria-label={t("actions.selectRow")}
            checked={isRowSelected(row)}
            onCheckedChange={(value) =>
              handleRowSelectionChange(row, Boolean(value))
            }
          />
        ),
        size: 32,
        enableSorting: false,
        enableHiding: false,
      },
      {
        id: "fullName",
        accessorKey: "fullName",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.name.label")}
          />
        ),
        cell: ({ row }) => (
          <ContactNameCell
            avatarClassName="size-9"
            channel={
              row.original.contactInboxes?.[0]?.channel as
                | ChannelType
                | undefined
            }
            contact={row.original}
            conversationId={row.original.conversation?.id}
            workspaceId={workspaceId}
          />
        ),
        meta: {
          label: t("fields.name.label"),
          placeholder: t("fields.name.placeholder"),
          variant: "text",
          // The column id ("fullName") matches the DB column so sorting
          // works directly, but the filter must persist under the server's
          // "keyword" query param — it searches name, email, and phone, not
          // just fullName.
          filterKey: "keyword",
        },
        enableColumnFilter: true,
        enableHiding: false,
      },
      {
        accessorKey: "source",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.source.label")}
          />
        ),
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            {[
              ...new Set(
                row.original.contactInboxes?.map(
                  (contactInbox) => contactInbox.source,
                ) ?? [],
              ),
            ].map((source) => {
              const labelKey = `condition.sources.${source}` as const
              return (
                <span key={source}>
                  {t.has(labelKey) ? t(labelKey) : source}
                </span>
              )
            })}
          </div>
        ),
        enableSorting: false,
        enableHiding: false,
        meta: {
          label: t("fields.source.label"),
        },
      },
      {
        accessorKey: "assignee",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.assignee.label")}
          />
        ),
        cell: ({ row }) => (
          <Tooltip>
            <TooltipTrigger
              render={
                <div className="inline-block max-w-[200px] truncate">
                  {getUserName(
                    row.original.conversation?.assignedUser,
                    t("assignAdmin.unAssigned"),
                  )}
                </div>
              }
            />
            <TooltipContent>
              {getUserName(
                row.original.conversation?.assignedUser,
                t("assignAdmin.unAssigned"),
              )}
            </TooltipContent>
          </Tooltip>
        ),
        meta: {
          label: t("fields.assignee.label"),
        },
        enableSorting: false,
        enableHiding: false,
      },
      {
        id: "lastReadAt",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.lastRead.label")}
          />
        ),
        cell: ({ row }) => {
          const lastReadAt = getLatestContactLastReadAt(
            row.original.contactInboxes,
          )

          return (
            <div>
              {lastReadAt
                ? formatDistanceToNow(lastReadAt, { addSuffix: true })
                : null}
            </div>
          )
        },
        meta: {
          label: t("fields.lastRead.label"),
        },
        enableSorting: false,
        enableHiding: false,
      },
      {
        accessorKey: "createdAt",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.createdAt.label")}
          />
        ),
        cell: ({ row }) => format(row.original.createdAt, "yyyy/MM/dd"),
        meta: {
          label: t("fields.createdAt.label"),
        },
        enableSorting: true,
        enableHiding: false,
      },
    ],
    [
      canSelectAllMatching,
      excludedIds.size,
      handleRowSelectionChange,
      isRowSelected,
      selectAllMatching,
      t,
      workspaceId,
    ],
  )

  const { table } = useDataTable({
    data: tableData,
    columns,
    pageCount: tablePageCount,
    initialState: {
      pagination: {
        pageIndex: 0,
        pageSize: CONTACTS_DEFAULT_PER_PAGE,
      },
      sorting: [{ id: "createdAt", desc: true }],
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow) => originalRow.id,
    shallow: true,
    clearOnDefault: true,
  })

  const selectionScopeKey = useMemo(
    () =>
      JSON.stringify({
        keyword: listContactsInput.keyword,
        contactFilter: listContactsInput.contactFilter,
      }),
    [listContactsInput.contactFilter, listContactsInput.keyword],
  )

  const resetSelectionScope = useRef(selectionScopeKey)
  useEffect(() => {
    if (resetSelectionScope.current === selectionScopeKey) {
      return
    }
    resetSelectionScope.current = selectionScopeKey
    setSelectAllMatching(false)
    setExcludedIds(new Set())
    table.resetRowSelection()
  }, [selectionScopeKey, table])

  const selectionFailed = selectAllMatching && selectionQuery.isError
  useEffect(() => {
    if (!selectAllMatching) {
      return
    }
    if (!canSelectAllMatching || selectionQuery.isError) {
      setSelectAllMatching(false)
      setExcludedIds(new Set())
    }
  }, [canSelectAllMatching, selectAllMatching, selectionQuery.isError])
  useEffect(() => {
    if (selectionFailed) {
      toast.error(t("messages.unknownError"))
    }
  }, [selectionFailed, t])

  const manualSelectedRows = table.getFilteredSelectedRowModel().rows
  const allMatchingRows = selectAllMatching
    ? (selectionQuery.data?.data ?? [])
    : []
  const allMatchingSelectedRows = allMatchingRows.filter(
    (row) => !excludedIds.has(row.id),
  )
  const selectedContactIds = selectAllMatching
    ? allMatchingSelectedRows.map((row) => row.id)
    : manualSelectedRows.map((row) => row.id)
  const selectedConversationIds = selectAllMatching
    ? allMatchingSelectedRows
        .map((row) => row.conversationId)
        .filter((id): id is string => Boolean(id))
    : manualSelectedRows
        .map((row) => row.original.conversation?.id)
        .filter((id): id is string => Boolean(id))
  let selectedCount = manualSelectedRows.length
  if (selectAllMatching) {
    selectedCount = selectionQuery.data
      ? allMatchingSelectedRows.length
      : getSelectedCount({ mode: "all", excludedIds }, tableTotalCount)
  }
  const selectionPending =
    selectAllMatching &&
    (selectionQuery.isPending ||
      selectionQuery.isFetching ||
      selectionQuery.isError)
  const resetSelection = useCallback(() => {
    setSelectAllMatching(false)
    setExcludedIds(new Set())
  }, [])

  const handleContactFilterChange = useCallback(
    (next: ContactFilterCriteria) => {
      if (urlListInput.page !== 1) {
        setFilterChangedOnPage(urlListInput.page)
        table.setPageIndex(0)
      }
      setContactFilter(next)
    },
    [setContactFilter, table, urlListInput.page],
  )

  if (!contactsResponse && contactsQuery.isPending) {
    return <DataTableSkeleton columnCount={6} filterCount={1} rowCount={10} />
  }

  if (!contactsResponse && contactsQuery.isError) {
    return (
      <div className="flex flex-col items-start gap-3" role="alert">
        <p>{t("messages.unknownError")}</p>
        <Button onClick={() => contactsQuery.refetch()} type="button">
          {t("actions.retry")}
        </Button>
      </div>
    )
  }

  return (
    <DataTable
      aria-busy={contactsQuery.isFetching}
      className="[&_tbody_td]:py-3 [&_tbody_td]:text-[15px] [&_tbody_tr]:h-16"
      mobileCard={(row) => (
        <ContactCard
          onSelectedChange={(selected) =>
            handleRowSelectionChange(row, selected)
          }
          row={row}
          selected={isRowSelected(row)}
          workspaceId={workspaceId}
        />
      )}
      table={table}
    >
      {showContactFilterPanel && (
        <ContactListFilterPanel
          excludeFields={excludedFilterFields}
          filter={contactFilter}
          onFilterChange={handleContactFilterChange}
        />
      )}
      {contactsQuery.isFetching ? (
        <span aria-live="polite" className="sr-only" role="status">
          {t("actions.loading")}
        </span>
      ) : null}
      <DataTableToolbar table={table}>
        <span className="whitespace-nowrap text-muted-foreground text-sm">
          {totalCountLabel}
        </span>
        {selectedCount > 0 ? (
          <span className="whitespace-nowrap text-muted-foreground text-sm">
            {t("contacts.selectedCount", {
              count: formatter.number(selectedCount),
            })}
          </span>
        ) : null}
        <ContactListFilterButton
          active={isContactFilterActive}
          filter={contactFilter}
          onToggle={() => setShowContactFilterPanel((current) => !current)}
          open={showContactFilterPanel}
        />
        <ContactListAction
          disabled={contactsQuery.isPlaceholderData}
          exportAll={selectAllMatching && excludedIds.size === 0}
          filter={exportFilter}
          onSelectionReset={resetSelection}
          selectedContactIds={selectedContactIds}
          selectedConversationIds={selectedConversationIds}
          selectionPending={selectionPending}
          table={table}
          workspaceId={workspaceId}
        />
      </DataTableToolbar>
    </DataTable>
  )
}
