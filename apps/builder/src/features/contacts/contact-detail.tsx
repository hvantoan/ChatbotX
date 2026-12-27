"use client"

import {
  contactLanguageOptions,
  contactTimezoneOptions,
  normalizeStoredTimezone,
  offsetFromStoredTimezone,
} from "@inboxos.io/business/contact-locale"
import type {
  ChannelType,
  CustomFieldType,
  FillableContactKey,
  ZaloPersonalGroupMembershipStatus,
} from "@inboxos.io/database/partials"
import {
  channelTypes,
  customFieldTypes,
  fillableContactKeys,
} from "@inboxos.io/database/partials"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@inboxos.io/ui/components/ui/avatar"
import { Badge } from "@inboxos.io/ui/components/ui/badge"
import { Button } from "@inboxos.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@inboxos.io/ui/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@inboxos.io/ui/components/ui/dropdown-menu"
import { CALL_CAPABLE_CHANNELS } from "@inboxos.io/utils/channel"
import {
  formatCustomFieldValueInTimeZone,
  isTemporalCustomFieldType,
  resolveTemporalCustomFieldFormValue,
} from "@inboxos.io/utils/datetime"
import {
  AtSignIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  FingerprintIcon,
  IdCardIcon,
  LanguagesIcon,
  type LucideIcon,
  MegaphoneIcon,
  PhoneIcon,
  TextIcon,
  UserRoundIcon,
  UsersIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { contactDisplayName } from "@/features/contacts/lib/contact-display-name"
import { RequestCallPermissionDialog } from "@/features/integration-whatsapp/calling/request-call-permission-dialog"
import { useOutboundCallMode } from "@/features/integration-whatsapp/calling/voip/use-outbound-call-mode"
import { useWhatsappCallStarter } from "@/features/integration-whatsapp/calling/voip/use-whatsapp-call-starter"
import { useOptionalWhatsappVoipCallContext } from "@/features/integration-whatsapp/calling/voip/whatsapp-voip-call-context"
import { useWorkspaceId } from "@/hooks/routing"
import { useChatStore } from "../chat/store/chat-store-provider"
import { getBrowserTimezone } from "../contact-filter/lib/timezone"
import type { ContactInboxResource } from "../contact-inboxes/schema/resource"
import { ContactCustomFieldManage } from "../custom-fields/contact-custom-field-manage"
import { formatCustomFieldDisplayValue } from "../custom-fields/lib/format-custom-field-display-value"
import { customFieldIconsMap } from "../custom-fields/provider/custom-field-hook"
import { EditContactField } from "./edit-contact-field"
import { resolveSourceIdentity } from "./lib/channel-identity"
import { toHttpUrl } from "./lib/http-url"
import { ResetContactCustomFieldsDialog } from "./reset-contact-custom-fields-dialog"
import type { GetContactResponse } from "./schema/query"
import type { ContactEditableField } from "./schema/resource"
import { useAvatarUrl } from "./utils"

const READ_ONLY_VALUE_CLASS =
  "inline-flex h-8 flex-1 items-center justify-start truncate rounded-md px-3 text-[12px]"

// Read-only field value: an external link when the field carries an `href`
// (e.g. the ad source URL), otherwise plain muted text.
const GROUP_STATUS_KEY: Record<ZaloPersonalGroupMembershipStatus, string> = {
  active: "fields.zalo_personal.groupInfo.statusActive",
  left: "fields.zalo_personal.groupInfo.statusLeft",
  not_found: "fields.zalo_personal.groupInfo.statusNotFound",
}

const GROUP_STATUS_VARIANT: Record<
  ZaloPersonalGroupMembershipStatus,
  "default" | "secondary" | "destructive"
> = {
  active: "default",
  left: "secondary",
  not_found: "destructive",
}

const COPYABLE_READ_ONLY_KEYS = new Set([
  "contactId",
  "sourceId",
  "sourceUserId",
  "sourceUsername",
  "groupId",
])

export type ContactDetailGroupInfo = {
  groupId: string
  totalMember?: number | null
  membershipStatus?: ZaloPersonalGroupMembershipStatus | null
  syncedAt?: Date | string | null
  avatar?: string | null
}

function formatSyncedAtValue(
  syncedAt: Date | string | null | undefined,
): string | null {
  if (!syncedAt) {
    return null
  }
  const date = syncedAt instanceof Date ? syncedAt : new Date(syncedAt)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)
}

function ReadOnlyFieldValue({
  copyLabel,
  href,
  valueToCopy,
  children,
}: {
  copyLabel?: string
  href?: string | null
  valueToCopy?: string | null
  children: React.ReactNode
}) {
  const t = useTranslations()

  const handleCopy = () => {
    if (!valueToCopy) {
      return
    }
    navigator.clipboard
      ?.writeText(valueToCopy)
      .then(() => {
        toast.success(t("messages.copiedToClipboard"))
      })
      .catch(() => undefined)
  }

  if (href) {
    return (
      <a
        className={`${READ_ONLY_VALUE_CLASS} text-primary underline hover:text-primary/80`}
        href={href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {children}
      </a>
    )
  }
  return (
    <div
      className={`${READ_ONLY_VALUE_CLASS} group/readonly justify-between gap-1 pe-1 text-muted-foreground`}
    >
      <div className="min-w-0 truncate">{children}</div>
      {copyLabel && valueToCopy ? (
        <Button
          aria-label={t("messages.copyFieldValue", { label: copyLabel })}
          className="size-6 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/readonly:opacity-100"
          onClick={handleCopy}
          size="icon"
          title={t("messages.copyFieldValue", { label: copyLabel })}
          type="button"
          variant="ghost"
        >
          <CopyIcon className="size-3" />
        </Button>
      ) : null}
    </div>
  )
}

const formatGender = (
  gender: string | null | undefined,
  t: (key: string) => string,
) => {
  switch (gender) {
    case "male":
    case "female":
    case "unknown":
      return t(`fields.gender.${gender}`)
    default:
      return gender
  }
}

const formatTimezoneOffset = (timezone: string | null | undefined) => {
  const offset = offsetFromStoredTimezone(timezone)
  if (!offset) {
    return null
  }

  return offset.startsWith("-") || offset.startsWith("+")
    ? `UTC${offset}`
    : `UTC+${offset}`
}

const formatTimezoneLabel = (timezone: string | null | undefined) => {
  const normalizedTimezone = normalizeStoredTimezone(timezone)
  if (!normalizedTimezone) {
    return normalizedTimezone
  }

  const offsetLabel = formatTimezoneOffset(normalizedTimezone)
  return offsetLabel
    ? `${normalizedTimezone} (${offsetLabel})`
    : normalizedTimezone
}

const timezoneOptions = contactTimezoneOptions.map((option) => ({
  label: formatTimezoneLabel(option.value) ?? option.label,
  value: option.value,
}))

const getLanguageLabel = (
  language: string | null | undefined,
  t: (key: string) => string,
) => {
  const option = contactLanguageOptions.find((item) => item.value === language)
  return option ? t(option.labelKey) : language
}

type ScopedIdentityRowConfig = {
  key: "sourceUserId" | "sourceUsername"
  icon: LucideIcon
  labelKey: string
}

/**
 * Per-channel display config for the channel-scoped identity columns on
 * ContactInbox (`sourceUserId`/`sourceUsername`). Labels are channel-branded,
 * so each channel that populates these columns declares its own rows here —
 * adding a channel is one config entry, no branching.
 */
const scopedIdentityRowsByChannel: Partial<
  Record<ChannelType, readonly ScopedIdentityRowConfig[]>
> = {
  [channelTypes.enum.whatsapp]: [
    {
      key: "sourceUserId",
      icon: FingerprintIcon,
      labelKey: "fields.channelIdentity.bsuid",
    },
    {
      key: "sourceUsername",
      icon: AtSignIcon,
      labelKey: "fields.waUserName.label",
    },
  ],
}

const buildSourceIdField = (
  contactInbox: ContactInboxResource | undefined,
  t: (key: string) => string,
): ContactEditableField[] => {
  const identity = resolveSourceIdentity(contactInbox)
  if (!identity) {
    return []
  }
  return [
    {
      key: "sourceId",
      icon: FingerprintIcon,
      label: t(identity.labelKey),
      value: identity.value,
      type: "shortText",
      readOnly: true,
    },
  ]
}

const buildScopedIdentityFields = (
  contactInbox: ContactInboxResource | undefined,
  t: (key: string) => string,
): ContactEditableField[] => {
  const parsedChannel = channelTypes.safeParse(contactInbox?.channel)
  if (!(contactInbox && parsedChannel.success)) {
    return []
  }
  const rows = scopedIdentityRowsByChannel[parsedChannel.data] ?? []
  return rows.flatMap((row): ContactEditableField[] => {
    const value = contactInbox[row.key]
    if (!value) {
      return []
    }
    return [
      {
        key: row.key,
        icon: row.icon,
        label: t(row.labelKey),
        value,
        type: "shortText",
        readOnly: true,
      },
    ]
  })
}

/**
 * Standalone per number so resolve/mount hooks only run for a number the
 * agent committed to. autoTrigger mode mounts only after picker selection
 * and fires the action with no control of its own. The picker itself never
 * renders a starter/dialog inside DropdownMenuContent, so close-on-click +
 * portal-unmount can't tear a dialog down mid-click.
 */
function ContactPanelCallEntry({
  autoTrigger,
  contactInboxId,
  inboxId,
  contactName,
  conversationId,
}: {
  autoTrigger?: boolean
  contactInboxId: string
  /**
   * The picked ContactInbox's inboxId — pins RequestCallPermissionDialog's send
   * to the number the agent actually picked. Without it, the action falls back
   * to any WhatsApp ContactInbox of the contact, which can send from the wrong
   * business number.
   */
  inboxId: string
  contactName?: string | null
  conversationId: string
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  // Read directly rather than via starter.voipCallContext (which needs
  // outboundCallMode first) so the mode query itself can be gated on it —
  // calling disabled for this workspace/member must never fire the action.
  const voipCallContext = useOptionalWhatsappVoipCallContext()
  const outboundCallModeQuery = useOutboundCallMode(
    workspaceId,
    conversationId,
    contactInboxId,
    { enabled: Boolean(voipCallContext) },
  )
  const starter = useWhatsappCallStarter({
    conversationId,
    contactInboxId,
    contactName,
    outboundCallMode: outboundCallModeQuery.data,
  })
  const needsPermissionRequest = starter.isVoipMode && !starter.canDialDirectly
  const hasAutoTriggeredRef = useRef(false)

  useEffect(() => {
    if (
      !(autoTrigger && voipCallContext) ||
      starter.isResolvingMode ||
      hasAutoTriggeredRef.current
    ) {
      return
    }
    hasAutoTriggeredRef.current = true
    // A number needing permission first renders RequestCallPermissionDialog
    // auto-opened below instead — dialing it would only bounce back with a
    // needsPermission alert.
    if (!needsPermissionRequest) {
      starter.handleClick()
    }
  }, [
    autoTrigger,
    voipCallContext,
    starter.isResolvingMode,
    starter.handleClick,
    needsPermissionRequest,
  ])

  // The mode query never surfaces feedback on its own (retries are off, so it
  // would sit resolving forever). Access denial no longer reaches here as a
  // thrown error — it's ordinary data handled by the shared starter's mode:
  // none path. What's left is the generic failure case (network failure,
  // unexpected throw), so any resolve error gets the same generic toast without
  // a string compare. Not gated on autoTrigger either, since that left the
  // button permanently disabled with no feedback.
  useEffect(() => {
    if (!outboundCallModeQuery.isError) {
      return
    }
    toast.error(t("whatsapp.calls.outbound.callFailed"))
  }, [outboundCallModeQuery.isError, t])

  // Calling disabled for this workspace/member — no control at all, same as
  // every other call trigger.
  if (!voipCallContext) {
    return null
  }

  if (starter.isResolvingMode) {
    if (outboundCallModeQuery.isError) {
      // A resolve failure never retries (a 403 never succeeds on retry), so
      // outboundCallMode would otherwise stay undefined and the button disabled
      // forever. Render it enabled instead; a click re-shows the failure toast.
      return autoTrigger ? null : (
        <Button
          aria-label={t("whatsapp.calls.startCall")}
          onClick={() => toast.error(t("whatsapp.calls.outbound.callFailed"))}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      )
    }
    return autoTrigger ? null : (
      <Button
        aria-label={t("whatsapp.calls.startCall")}
        disabled
        size="icon"
        type="button"
        variant="ghost"
      >
        <PhoneIcon aria-hidden />
      </Button>
    )
  }

  if (needsPermissionRequest) {
    return (
      <RequestCallPermissionDialog
        conversationId={conversationId}
        defaultOpen={autoTrigger}
        inboxId={inboxId}
        workspaceId={workspaceId}
      >
        <Button
          aria-label={t("whatsapp.calls.permissionRequestTitle")}
          className={autoTrigger ? "sr-only" : undefined}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      </RequestCallPermissionDialog>
    )
  }

  return (
    <>
      {!autoTrigger && (
        <Button
          aria-label={t("whatsapp.calls.startCall")}
          disabled={starter.isDialing || starter.isResolvingMode}
          onClick={starter.handleClick}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PhoneIcon aria-hidden />
        </Button>
      )}
      {starter.dialogs}
    </>
  )
}

export const ContactDetail = ({
  activeConversationId,
  contact,
  groupInfo,
  isGroup = false,
  onCustomFieldsReset = () => undefined,
}: {
  activeConversationId: string | null
  contact: GetContactResponse | null
  groupInfo?: ContactDetailGroupInfo
  isGroup?: boolean
  onCustomFieldsReset?: () => void
}) => {
  const t = useTranslations()

  const workspaceId = useWorkspaceId()
  const { conversations, updateContact } = useChatStore((state) => state)
  const avatarUrl = useAvatarUrl(contact)
  const [timezone, setTimezone] = useState("UTC")
  const [isDetailsOpen, setIsDetailsOpen] = useState(true)

  // The contact panel's call control: every contactInbox of this conversation's
  // contact on a channel that can carry calls, in list order. 0 → no control; 1
  // → direct-dial button; 2+ → a picker.
  const activeConversationForCall = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  )
  const callableContactInboxes =
    activeConversationForCall?.contactInboxes.filter((contactInbox) =>
      CALL_CAPABLE_CHANNELS.some((channel) => channel === contactInbox.channel),
    ) ?? []
  // Instagram handle shown under the avatar; absent when the contact has no
  // Instagram inbox or the handle was never captured.
  const instagramUsername =
    activeConversationForCall?.contactInboxes.find(
      (contactInbox) =>
        contactInbox.channel === channelTypes.enum.instagram &&
        contactInbox.sourceUsername,
    )?.sourceUsername ?? null
  // Destructured behind the length check above so a single-number conversation
  // can never dial an empty-string contactInboxId.
  const [soleCallableContactInbox] =
    callableContactInboxes.length === 1 ? callableContactInboxes : []

  // The picker's committed selection — a token alongside the id so re-picking
  // the same row still remounts ContactPanelCallEntry and re-fires its auto-
  // trigger. inboxId is captured at pick time so RequestCallPermissionDialog
  // pins to the exact number picked instead of re-deriving it later.
  const [callSelection, setCallSelection] = useState<{
    contactInboxId: string
    inboxId: string
    token: number
  } | null>(null)

  // A stale selection from a prior conversation must never carry over — it
  // would resolve a foreign contactInbox against the newly active conversation.
  // Reset during render (React's "adjusting state when a prop changes"
  // pattern), not in an effect, so the stale combination is never even passed
  // down for one render.
  const [callSelectionConversationId, setCallSelectionConversationId] =
    useState(activeConversationId)
  if (activeConversationId !== callSelectionConversationId) {
    setCallSelectionConversationId(activeConversationId)
    setCallSelection(null)
  }

  const [selectedField, setSelectedField] =
    useState<ContactEditableField | null>(null)
  const [selectedFieldAnchor, setSelectedFieldAnchor] =
    useState<HTMLElement | null>(null)

  const openFieldEditor = (
    field: ContactEditableField,
    anchorElement: HTMLElement,
  ) => {
    setSelectedFieldAnchor(anchorElement)
    setSelectedField(field)
  }

  const closeFieldEditor = () => {
    setSelectedField(null)
    setSelectedFieldAnchor(null)
  }

  const [contactFields, setContactFields] = useState<ContactEditableField[]>([])

  useEffect(() => {
    setTimezone(getBrowserTimezone())
  }, [])

  const genderOptions = useMemo(
    () => [
      { label: t("fields.gender.male"), value: "male" },
      { label: t("fields.gender.female"), value: "female" },
      { label: t("fields.gender.unknown"), value: "unknown" },
    ],
    [t],
  )

  const languageOptions = useMemo(
    () =>
      contactLanguageOptions.map((option) => ({
        label: t(option.labelKey),
        value: option.value,
      })),
    [t],
  )

  const getContactFieldDisplayValue = (
    key: string,
    value: string,
    type: CustomFieldType,
  ) => {
    switch (key) {
      case "language":
        return getLanguageLabel(value, t)
      case "gender":
        return formatGender(value, t)
      case "timezone":
        return formatTimezoneLabel(value)
      default:
        return formatCustomFieldDisplayValue(type, value, timezone, {
          false: t("fields.boolean.false"),
          true: t("fields.boolean.true"),
        })
    }
  }

  const handleCustomFieldDeleted = (customFieldId: string) => {
    setContactFields((previous) =>
      previous.filter((field) => field.key !== customFieldId),
    )
  }

  // Reset clears every custom-field VALUE, so every custom-field row goes away
  // — same as deleting them one by one. Keyed on the row flag, not on
  // `contact.customFields`: a field added and saved in this session is not in
  // the cached contact yet, but its value is in the database and must reset.
  const handleCustomFieldsReset = () => {
    setContactFields((previous) =>
      previous.filter((field) => !field.isCustomField),
    )
    onCustomFieldsReset()
  }

  const handleCustomFieldUpdated = (fieldKey: string, value: string) => {
    setContactFields((previous) =>
      previous.map((field) =>
        field.key === fieldKey
          ? {
              ...field,
              formValue: value,
              value: isTemporalCustomFieldType(field.type)
                ? formatCustomFieldValueInTimeZone(field.type, value, timezone)
                : getContactFieldDisplayValue(fieldKey, value, field.type),
            }
          : field,
      ),
    )
    // Only fillable columns (name/email/phone/gender/timezone) live on
    // ContactResource / conversation.contact — arbitrary custom fields are
    // stored separately and never read from the chat store, so patching it
    // for those would be a no-op key that never matches.
    if (
      contact &&
      fillableContactKeys.includes(fieldKey as FillableContactKey)
    ) {
      updateContact(contact.id, { [fieldKey]: value })
    }
  }

  const handleChooseCustomField = (field: {
    id: string
    name: string
    type: CustomFieldType
  }) => {
    setContactFields((previous) => [
      ...previous,
      {
        key: field.id,
        icon: customFieldIconsMap[field.type],
        label: field.name,
        value: "",
        type: field.type,
        isCustomField: true,
      },
    ])
  }

  useEffect(() => {
    if (activeConversationId) {
      const conversation = conversations.find(
        (item) => item.id === activeConversationId,
      )

      if (conversation?.contact) {
        const activeContactInbox = conversation.contactInboxes[0]
        // The ad the contact clicked from (any ad-attributed inbox), shown as
        // a link under the channel identity rows. Guarded to http(s) so a
        // non-navigable / `javascript:` referral value never becomes an anchor
        // href.
        const rawAdSourceUrl = conversation.contactInboxes.find(
          (contactInbox) => contactInbox.adReferral?.sourceUrl,
        )?.adReferral?.sourceUrl
        const adSourceUrl = toHttpUrl(rawAdSourceUrl)
        const tmpContactFields: ContactEditableField[] = [
          {
            key: "contactId",
            icon: IdCardIcon,
            label: t("fields.contactId.label"),
            value: conversation.contact.id,
            type: "shortText",
            readOnly: true,
          },
          ...buildSourceIdField(activeContactInbox, t),
          ...buildScopedIdentityFields(activeContactInbox, t),
          ...(adSourceUrl
            ? [
                {
                  key: "adSource",
                  icon: MegaphoneIcon,
                  label: t("fields.adSource.label"),
                  value: adSourceUrl,
                  href: adSourceUrl,
                  type: "shortText" as const,
                  readOnly: true,
                },
              ]
            : []),
          {
            key: "language",
            icon: LanguagesIcon,
            label: t("fields.language.label"),
            value: getLanguageLabel(activeContactInbox?.language, t),
            formValue: activeContactInbox?.language,
            contactInboxId: activeContactInbox?.id,
            options: languageOptions,
            type: "shortText",
          },
          {
            key: "gender",
            icon: UserRoundIcon,
            label: t("fields.gender.label"),
            value: formatGender(conversation.contact.gender, t),
            formValue: conversation.contact.gender,
            options: genderOptions,
            type: "shortText",
          },
          {
            key: "timezone",
            icon: ClockIcon,
            label: t("fields.timezone.label"),
            value: formatTimezoneLabel(conversation.contact.timezone),
            formValue:
              normalizeStoredTimezone(conversation.contact.timezone) ??
              conversation.contact.timezone,
            options: timezoneOptions,
            type: "shortText",
          },
          {
            key: "email",
            icon: AtSignIcon,
            label: t("fields.email.label"),
            value: conversation.contact.email,
            type: "shortText",
          },
          {
            key: "firstName",
            icon: TextIcon,
            label: t("fields.firstName.label"),
            value: conversation.contact.firstName,
            type: "shortText",
          },
          {
            key: "lastName",
            icon: TextIcon,
            label: t("fields.lastName.label"),
            value: conversation.contact.lastName,
            type: "shortText",
          },
          {
            key: "phoneNumber",
            icon: PhoneIcon,
            label: t("fields.phoneNumber.label"),
            value: conversation.contact.phoneNumber,
            type: "shortText",
          },
        ]

        for (const contactCustomField of contact?.customFields ?? []) {
          const parsedType = customFieldTypes.safeParse(contactCustomField.type)
          if (!parsedType.success) {
            continue
          }
          const type = parsedType.data
          tmpContactFields.push({
            key: contactCustomField.id,
            icon: customFieldIconsMap[type],
            label: contactCustomField.name,
            value: formatCustomFieldDisplayValue(
              type,
              contactCustomField.value,
              timezone,
              {
                false: t("fields.boolean.false"),
                true: t("fields.boolean.true"),
              },
            ),
            formValue: isTemporalCustomFieldType(type)
              ? resolveTemporalCustomFieldFormValue(
                  type,
                  contactCustomField.value,
                )
              : contactCustomField.value,
            type,
            isCustomField: true,
          })
        }

        setContactFields(tmpContactFields)
      } else {
        setContactFields([])
      }
    } else {
      setContactFields([])
    }
  }, [
    activeConversationId,
    conversations,
    contact,
    genderOptions,
    languageOptions,
    timezone,
    t,
  ])

  const groupFields = useMemo<ContactEditableField[]>(() => {
    if (!(isGroup && contact && groupInfo)) {
      return []
    }
    const formattedSyncedAt = formatSyncedAtValue(groupInfo.syncedAt)
    const rows: ContactEditableField[] = [
      {
        key: "groupId",
        icon: UsersIcon,
        label: t("fields.zalo_personal.groupInfo.groupId"),
        value: groupInfo.groupId,
        type: "shortText",
        readOnly: true,
      },
      {
        key: "contactId",
        icon: IdCardIcon,
        label: t("fields.zalo_personal.groupInfo.conversationId"),
        value: contact.id,
        type: "shortText",
        readOnly: true,
      },
    ]
    if (groupInfo.totalMember != null && groupInfo.totalMember >= 0) {
      rows.push({
        key: "memberCount",
        icon: UsersIcon,
        label: t("fields.zalo_personal.groupInfo.memberCount"),
        value: t("fields.zalo_personal.groupInfo.memberCountValue", {
          count: groupInfo.totalMember,
        }),
        type: "shortText",
        readOnly: true,
      })
    }
    if (groupInfo.membershipStatus) {
      rows.push({
        key: "membershipStatus",
        icon: FingerprintIcon,
        label: t("fields.zalo_personal.groupInfo.status"),
        value: t(GROUP_STATUS_KEY[groupInfo.membershipStatus]),
        type: "shortText",
        readOnly: true,
      })
    }
    rows.push({
      key: "syncedAt",
      icon: ClockIcon,
      label: t("fields.zalo_personal.groupInfo.syncedAt"),
      value:
        formattedSyncedAt ?? t("fields.zalo_personal.groupMembers.neverSynced"),
      type: "shortText",
      readOnly: true,
    })
    return rows
  }, [isGroup, contact, groupInfo, t])

  const displayedFields = isGroup ? groupFields : contactFields
  const displayAvatarUrl = isGroup
    ? (groupInfo?.avatar ?? avatarUrl)
    : avatarUrl
  const displayName = contact ? contactDisplayName(contact) : null
  const primaryCopyId = isGroup
    ? (groupInfo?.groupId ?? contact?.id)
    : contact?.id
  const primaryCopyLabel = isGroup
    ? t("fields.zalo_personal.groupInfo.groupId")
    : t("fields.contactId.label")

  return contact ? (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 py-2">
        <Avatar
          className={isGroup ? "size-14 rounded-lg" : "size-14 rounded-full"}
        >
          <AvatarImage
            alt={displayName ?? contact.firstName ?? ""}
            className="object-cover"
            src={displayAvatarUrl}
          />
          <AvatarFallback className={isGroup ? "rounded-lg" : undefined}>
            {isGroup ? (
              <UsersIcon className="size-5 text-muted-foreground" />
            ) : (
              "NA"
            )}
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="truncate font-semibold text-sm">
            {displayName ?? contact.id}
          </div>
          {isGroup ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {groupInfo?.membershipStatus ? (
                <Badge
                  className="px-1.5 py-0 text-[10px]"
                  variant={GROUP_STATUS_VARIANT[groupInfo.membershipStatus]}
                >
                  {t(GROUP_STATUS_KEY[groupInfo.membershipStatus])}
                </Badge>
              ) : null}
              {groupInfo?.totalMember != null && groupInfo.totalMember > 0 ? (
                <span className="text-muted-foreground text-xs">
                  {t("fields.zalo_personal.groupInfo.memberCountValue", {
                    count: groupInfo.totalMember,
                  })}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
              {instagramUsername && (
                <a
                  className="hover:text-foreground hover:underline"
                  href={`https://www.instagram.com/${encodeURIComponent(instagramUsername)}`}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  @{instagramUsername}
                </a>
              )}
              {!instagramUsername && contact.phoneNumber ? (
                <span className="truncate">{contact.phoneNumber}</span>
              ) : null}
            </div>
          )}
        </div>
        {primaryCopyId ? (
          <Button
            aria-label={t("messages.copyFieldValue", {
              label: primaryCopyLabel,
            })}
            className="size-7 shrink-0"
            onClick={() => {
              navigator.clipboard
                ?.writeText(primaryCopyId)
                .then(() => {
                  toast.success(t("messages.copiedToClipboard"))
                })
                .catch(() => undefined)
            }}
            size="icon"
            title={t("messages.copyFieldValue", { label: primaryCopyLabel })}
            type="button"
            variant="ghost"
          >
            <CopyIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {!isGroup && activeConversationForCall && soleCallableContactInbox && (
        <div className="mb-1 flex justify-center">
          <ContactPanelCallEntry
            contactInboxId={soleCallableContactInbox.id}
            contactName={contactDisplayName(contact)}
            conversationId={activeConversationForCall.id}
            inboxId={soleCallableContactInbox.inboxId}
          />
        </div>
      )}
      {!isGroup &&
        activeConversationForCall &&
        callableContactInboxes.length > 1 && (
          <div className="mb-1 flex justify-center">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={t("whatsapp.calls.startCall")}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <PhoneIcon aria-hidden />
                  </Button>
                }
              />
              <DropdownMenuContent align="center">
                {callableContactInboxes.map((contactInbox) => (
                  <DropdownMenuItem
                    key={contactInbox.id}
                    onClick={() =>
                      setCallSelection((previous) => ({
                        contactInboxId: contactInbox.id,
                        inboxId: contactInbox.inboxId,
                        token: (previous?.token ?? 0) + 1,
                      }))
                    }
                  >
                    <PhoneIcon aria-hidden className="size-3.5" />
                    {contactInbox.inbox.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {callSelection && (
              <ContactPanelCallEntry
                autoTrigger
                contactInboxId={callSelection.contactInboxId}
                contactName={contactDisplayName(contact)}
                conversationId={activeConversationForCall.id}
                inboxId={callSelection.inboxId}
                key={`${callSelection.contactInboxId}-${callSelection.token}`}
              />
            )}
          </div>
        )}
      <Collapsible
        className="border-t pt-1"
        onOpenChange={setIsDetailsOpen}
        open={isDetailsOpen}
      >
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-none p-2 font-medium text-sm transition-colors hover:bg-muted/50">
          <span>
            {isGroup
              ? t("messages.groupDetailsSection")
              : t("messages.contactDetailsSection")}
          </span>
          <ChevronDownIcon
            className={`size-4 shrink-0 text-muted-foreground transition-transform duration-150 ${
              isDetailsOpen ? "rotate-180" : ""
            }`}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="pb-2">
          <div className="flex flex-col gap-1 font-medium text-[12px] text-gray-600">
            {displayedFields.map((editable) => {
              const fieldValue =
                editable.value && editable.value.length > 0 ? (
                  <span className="truncate dark:text-white">
                    {editable.value}
                  </span>
                ) : (
                  <span className="truncate italic">
                    {editable.readOnly
                      ? "--"
                      : `-- ${t("actions.clickToEdit")} --`}
                  </span>
                )

              const isCopyable =
                editable.readOnly && COPYABLE_READ_ONLY_KEYS.has(editable.key)

              return (
                <div
                  className="flex w-full items-center gap-2"
                  key={editable.key}
                >
                  <div className="flex w-28 shrink-0 items-center gap-1.5 truncate">
                    <editable.icon className="size-4 shrink-0" />
                    <div className="flex-1 truncate dark:text-gray-400">
                      {editable.label}
                    </div>
                  </div>

                  {editable.readOnly ? (
                    <ReadOnlyFieldValue
                      copyLabel={isCopyable ? editable.label : undefined}
                      href={editable.href}
                      valueToCopy={isCopyable ? editable.value : undefined}
                    >
                      {fieldValue}
                    </ReadOnlyFieldValue>
                  ) : (
                    <Button
                      className="min-w-0 flex-1 justify-start overflow-hidden text-[12px]"
                      onClick={(event) =>
                        openFieldEditor(editable, event.currentTarget)
                      }
                      size="sm"
                      variant="ghost"
                    >
                      {fieldValue}
                    </Button>
                  )}
                </div>
              )
            })}
            {!isGroup && (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-dashed pt-2">
                <ContactCustomFieldManage
                  disabledIds={contactFields.map((field) => field.key)}
                  onChooseCustomField={handleChooseCustomField}
                  workspaceId={workspaceId}
                />
                <ResetContactCustomFieldsDialog
                  contactId={contact.id}
                  disabled={!contactFields.some((field) => field.isCustomField)}
                  onSuccess={handleCustomFieldsReset}
                  workspaceId={workspaceId}
                />
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <EditContactField
        anchor={selectedFieldAnchor}
        contactId={contact.id}
        onDeleted={handleCustomFieldDeleted}
        onOpenChange={(open) => {
          if (!open) {
            closeFieldEditor()
          }
        }}
        onUpdated={handleCustomFieldUpdated}
        open={Boolean(selectedField)}
        targetField={selectedField}
        workspaceId={workspaceId}
      />
    </div>
  ) : null
}
