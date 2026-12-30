# InboxOS CLI

CLI for interacting with the InboxOS API.

Commands are automatically generated from the InboxOS public API spec — no manual update needed when new APIs are added.

CLI writes execute directly; MCP-only human approval (`x-mcp.hitlPolicy` and `_confirm`) does not gate CLI commands.

---

## Installation

```bash
npm install -g @hvantoan/inboxos
# or
pnpm install -g @hvantoan/inboxos
```

v2.0.0 renamed the npm package (`chatbotx` → `@hvantoan/inboxos`), the command (`chatbotx` → `inboxos`), and the environment variables (`CHATBOTX_*` → `INBOXOS_*`). Uninstall the old package first (`npm uninstall -g chatbotx`) so it cannot shadow the new command, then install the new one. The old `CHATBOTX_*` variables are still honoured this major with a warning, and `~/.chatbotX/config.json` is still read until the next `config set` moves it.

---

## Setup

### 1. Set API Configuration

Before running any command, save your API key and URL:

```bash
inboxos config set --apiKey <yourApiKey> --apiUrl <yourApiUrl>
```

- `--apiKey` — Workspace API key (found in InboxOS Settings → Developer → API Keys)
- `--apiUrl` — Base API URL of your instance, e.g. `https://app.chatbotx.io/api`

You can also set them individually:

```bash
inboxos config set --apiKey <yourApiKey>
inboxos config set --apiUrl https://app.chatbotx.io/api
```

Or via environment variables:

```bash
export INBOXOS_API_KEY=your_api_key
export INBOXOS_API_URL=https://app.chatbotx.io/api
```

For local dev with a self-signed certificate:

```bash
inboxos config set --allowSelfSignedCert true
# or
export INBOXOS_ALLOW_SELF_SIGNED_CERT=true
```

### 2. Global Options

Available on every command:

| Option | Description |
|---|---|
| `--apiKey` | Override API key for this run |
| `--apiUrl` | Override API URL for this run |
| `--allowSelfSignedCert` | Disable TLS cert validation |
| `--refresh-spec` | Force re-fetch the OpenAPI spec (clears cache) |

---

## Commands

### `config`

```bash
inboxos config set --apiKey <key> --apiUrl <url>
```

---

### `members`

```bash
inboxos members list                                # List workspace members
                                                     # [--page --perPage --sort --keyword]
inboxos members get <memberId>                      # Get workspace member
inboxos members create --email <email>              # Add a member directly, without an invite link:
                                                     # creates the account and emails a temporary password
                                                     # when the email has none, otherwise reuses the existing
                                                     # account (no password mail). [--name] [--permissions <json>]
                                                     # Refused if the email is already a member, the plan's
                                                     # team-member limit is reached, or the workspace belongs to
                                                     # a reseller tenant.
```

---

### `channels` (dead — do not use)

`channelsPublicRouter` (`/v1/channels/api/*`) is gated by a channel token, not a workspace token, so `isWorkspaceTokenOperation` filters every one of its operations out of the CLI. There is no `inboxos channels` command; running one silently no-ops (exit 0, no error). Use `inboxos inboxes list` instead — verified live against a running instance (`inboxos channels --help` shows no `channels` group at all; `inboxos inboxes --help` shows `list`).

```bash
inboxos inboxes list                                # List connected inboxes
```

---

### `me` / `realtime` (mobile app only — not in the CLI)

`/v1/me`, `/v1/me/workspaces`, `/v1/me/device-tokens`, `/v1/me/password`, `/v1/me/web-handoff` and `/v1/realtime/connect-token` act as a signed-in workspace member and need a native mobile app access token (`mobileAppToken` scheme, from `POST /api/auth/mobile/token`). A workspace token has no member identity, so `MOBILE_APP_TOKEN_ONLY_PATHS` (`apps/builder/src/lib/orpc/public-spec.ts`) marks them mobile-only and `isWorkspaceTokenOperation` filters them out of the CLI: there is no `inboxos me` or `inboxos realtime` group. Any new mobile-only path must be added to that set, or it surfaces here as a command that always 401s.

---

### `teams`

```bash
inboxos teams list                                  # List teams
inboxos teams get <id>                              # Get team
inboxos teams create --name <name>                  # Create team
inboxos teams update <id> --name <name>              # Update team
inboxos teams delete <id>                            # Delete team
inboxos teams member add <id> --userIds <userIds>    # Add members to team
inboxos teams member delete <id> --userIds <userIds> # Remove members from team
```

---

### `working-hours` (scope `inbox`)

Weekly schedules used to measure agent reply time within working hours. Intervals are in the workspace timezone: `weekday` 0=Sunday..6=Saturday, `startMinute`/`endMinute` are minutes since midnight, end-exclusive (`24:00` = 1440). A member belongs to at most one schedule. Get user ids from `inboxos members list`. See `docs/working-hours.md`.

```bash
inboxos working-hours list                          # List schedules
                                                     # [--page --perPage]
inboxos working-hours get <id>                      # Get schedule (intervals + memberUserIds)
inboxos working-hours create --name <name>          # Create schedule
                                                     # [--intervals <json>]  JSON array of {weekday,startMinute,endMinute}
                                                     # [--userIds <json>]    JSON array of user id strings
inboxos working-hours update <id>                   # [--name] [--intervals <json>] — JSON array of {weekday,startMinute,endMinute}; fully replaces
                                                     # [--dateOverrides <json>] — JSON array of {date,name?,ranges}; fully replaces this schedule's date overrides
                                                     #   (ranges [] = closed all day; a date override wins over a workspace holiday)
inboxos working-hours delete <id>                   # Delete schedule (members go back to wall-clock timing)
inboxos working-hours members update <id> --userIds <json>   # JSON array of user id strings; fully replaces members, moves users from other schedules
inboxos working-hours-holidays list                 # Workspace-wide holidays: dates that replace every schedule's weekly hours
inboxos working-hours-holidays create --date <YYYY-MM-DD> --ranges <json>   # [--name]; ranges [] = closed all day, else [{startMinute,endMinute}]
inboxos working-hours-holidays update <id>          # [--name] [--ranges <json>]; the date cannot change (delete + create)
inboxos working-hours-holidays delete <id>          # Delete a holiday
```

### `response-sla` (scope `inbox`)

How long a customer message may wait for a human reply, counted in the assigned agent's working hours (clock time for unassigned conversations and agents without a schedule). Filter the inbox with `inboxos conversations list --tags '["slaBreaching"]'` / `slaBreached`; the share of replies that met it is in `inboxos analytics human-agent-stats` (`responseSlaMetPercent`). See `docs/working-hours.md`.

```bash
inboxos response-sla get                            # The policy, or null when none is set
inboxos response-sla update --firstResponseTargetSeconds <n> --nextResponseTargetSeconds <n|null> --enabled <true|false>  # enabled defaults to true
                                                     # [--breachingThresholdPercent <1-99>] — full replacement; targets are 60..2592000 seconds
inboxos response-sla delete                         # Stop tracking; open deadlines are cleared
```

---

### `tags`

```bash
inboxos tags list                                   # Get all tags [--name --folderId --sort]
inboxos tags create --name <name>                   # Create tag [--folderId]
inboxos tags get <idOrName>                         # Get tag
inboxos tags update <id> --name <name>              # Rename tag [--folderId to move it]
inboxos tags delete <id>                            # Delete tag
```

---

### `custom-fields`

```bash
inboxos custom-fields list                          # Get all custom fields [--name --folderId --sort]
inboxos custom-fields create --name <name> --type <type>  # [--description --folderId]
inboxos custom-fields get <idOrName>                # Get custom field
inboxos custom-fields update <id> --name <name>     # [--description --folderId]
inboxos custom-fields delete <id>
```

---

### `bot-fields`

```bash
inboxos bot-fields list                             # Get all bot fields [--name --folderId --sort]
inboxos bot-fields create --name <name> --type <type> --value <value> --description <description>
                                                     # [--folderId]
inboxos bot-fields update --fields <fields>         # Set multiple bot field values, by id or name
                                                     # fields: JSON array of {id,value} or {name,value}
inboxos bot-fields get <idOrName>                   # Get bot field
inboxos bot-fields edit <idOrName>                  # [--name --type --description --folderId --value]  PATCH: omitted fields stay
inboxos bot-fields set <idOrName> --value <value>   # Set one bot field value (PUT /v1/bot-fields/{idOrName})
inboxos bot-fields delete <idOrName>                # Delete the bot field (definition and value)
inboxos bot-fields reset <idOrName>                 # Clear one bot field value, keep the field
inboxos bot-fields operations <idOrName> --operation <operation> --value <value>
                                                     # Same operations as the contact batch, by field type (atomic for increase/decrease/append/prepend)
inboxos bot-fields bulk-reset --ids <ids>           # Clear up to 100 bot field values by id
```

---

### `contacts`

The `<identifier>` parameter (`packages/business/src/contact/utils.ts` `parseContactIdentifier`, called via `contactService.resolveIdByIdentifier`) requires one of these prefixes — a bare value or unrecognized prefix throws `404 Invalid identifier format`:

| Format | Example | Lookup by |
|--------|---------|-----------|
| `id:<value>` | `id:123456789` | Contact ID |
| `email:<value>` | `email:user@example.com` | Email address |
| `phone:<value>` | `phone:+84708123123` | Phone number |

```bash
# Basic CRUD
inboxos contacts list                               # [--page --perPage --sort --keyword --contactFilter]
inboxos contacts create --email <email>             # [--phoneNumber --sourceUserId --contactId --firstName --lastName]  (WhatsApp: a phone number, a BSUID in --sourceUserId, or both)
inboxos contacts count                              # Count matching filter [--page --perPage --sort --keyword --contactFilter]
inboxos contacts get <identifier>
inboxos contacts update <identifier>
inboxos contacts delete <identifier>
inboxos contacts upsert add <identifier>            # Insert or update by identifier
inboxos contacts import --fileId <fileId> --channel <channel> --inboxId <inboxId>
                                                     # [--timezone --countryCode]
inboxos contacts block <identifier>
inboxos contacts unblock <identifier>
inboxos contacts filter-fields                      # Field/operator reference for --contactFilter
                                                     # [--surface flowCondition] also lists flow-only fields (isWithinWorkingHours)
                                                     # `pipelineItems` = pipelines + stages and the shapes of `pipelineItem` conditions
inboxos contacts ad-referrals <identifier>           # Ads the contact came from [--perPage --cursor]

# Discover IDs accepted by contactFilter.commentedOnPost
inboxos channel-posts list                           # [--limit --search --cursor]
inboxos channel-posts options-by-ids --ids <ids>     # Resolve saved-filter post labels

# Imports & exports
inboxos contacts import-template                    # CSV template as text [--language]
inboxos contacts imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
                                                     # Returns fileId + presigned PUT URL
inboxos contacts imports-files-headers <fileId>      # Column headers + suggestedColumnMap (spread into contacts import)
inboxos contacts imports                            # [--page --perPage --status --keyword --sort]
inboxos contacts find-by-imports <id>                # Get one import job
inboxos contacts export --fields <fields>            # [--contactIds --exportAll --filter]
inboxos contacts find-by-export-files <fileId>       # Poll export status/download URL
inboxos contacts export-files                        # Past exports, kept 7 days [--perPage --cursor]

# Bulk
inboxos contacts bulk-tags --contactIds <contactIds> --tags <tags>
inboxos contacts bulk-tags-remove --contactIds <contactIds> --tags <tags>
inboxos contacts bulk-delete --contactIds <contactIds>
inboxos contacts bulk-sequences --contactIds <contactIds> --sequenceIds <sequenceIds>
inboxos contacts bulk-sequences-remove --contactIds <contactIds> --sequenceIds <sequenceIds>
inboxos contacts bulk-tags-by-stats --source <broadcast|sequenceStep|commentAutomation> --eventType <event> --tags <tags>  # + --broadcastId | --sequenceId --stepId | --automationId

# Tags
inboxos contacts tags list <identifier>             # Get all tags on a contact
inboxos contacts tags update <identifier> --tags <tags>  # Replace all tags on contact
inboxos contacts tag add <identifier> --tagIds <tagIds>
inboxos contacts tag delete <identifier> --tagIds <tagIds>
inboxos contacts by-name add <identifier> --tags <tags>  # Add tags by name (creates missing ones)
inboxos contacts by-name delete <identifier> --tags <tags>  # Remove tags by name (nothing is created)

# Custom fields
inboxos contacts custom-fields list <identifier>    # Get all custom fields from contact
inboxos contacts custom-fields update <identifier> --operations <operations>
                                                     # Batch by field type: set, append, prepend, increase, decrease, clear, formula,
                                                     # setNow, dateExpression, addMinutes, addHours, addDays (all-or-nothing)
inboxos contacts custom-field get <identifier> <idOrName>
inboxos contacts set-custom-field <identifier> <idOrName> --value <value>   # Set one custom field
inboxos contacts custom-field delete <identifier> <idOrName>                # Clear ONE custom field
inboxos contacts clear-all-custom-fields <identifier>                       # Clear EVERY custom field

# Notes
inboxos contacts notes list <identifier>
inboxos contacts notes update <identifier> <noteId> --text <text>
inboxos contacts note add <identifier> --text <text>
inboxos contacts note delete <identifier> <noteId>

# Sequences
inboxos contacts sequences list <identifier>
inboxos contacts sequences update <identifier> --sequenceIds <sequenceIds>  # Replace subscriptions
inboxos contacts sequence add <identifier> --sequenceIds <sequenceIds>
inboxos contacts sequence delete <identifier> --sequenceIds <sequenceIds>

# Channel identities
inboxos contacts inboxes list <identifier>          # List per-channel contact-inbox connections
inboxos contacts refresh-profile add <identifier> --contactInboxId <contactInboxId>

# Messaging & Automation
inboxos contacts messages list <identifier>         # [--perPage --cursor]
inboxos contacts message get <identifier> <messageId>
inboxos contacts message send <identifier>          # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply
                                                     #  --aiDraftResolution '{"draftId":"<id>","status":"used"}']
inboxos contacts flow add <identifier> --flowId <flowId>  # [--inboxId]
inboxos contacts auto-replie add <identifier> --keyword <keyword>  # [--inboxId] (group name is singular — CLI-generated, not a typo)

# Coupons
inboxos contacts coupons list <identifier>          # List coupons issued to contact
```

---

### `conversations`

```bash
inboxos conversations list                          # [--botCategory --assignedId --channel --status --keyword
                                                     #  --botEnabled --tags --contactFilter --cursor --perPage --sort --view]
                                                     # Array/object filters are JSON strings: --status '["open"]'
                                                     # --view compact drops ad attribution and thread-control metadata from contactInboxes (default full)
inboxos conversations get <id>
inboxos conversations assign add <id> --assignedId <assignedId>  # null clears the assignee
inboxos conversations archive add <id>
inboxos conversations unarchive add <id>
inboxos conversations read add <id>
inboxos conversations unread add <id>
inboxos conversations follow add <id>
inboxos conversations unfollow add <id>
inboxos conversations enable-bot add <id>
inboxos conversations disable-bot add <id>

# Messages
inboxos conversations messages list <conversationId>  # [--perPage --cursor]
inboxos conversations message get <conversationId> <messageId> --createdAt <createdAt>
inboxos conversations flow-response get <conversationId> <messageId> --createdAt <createdAt>  # WhatsApp Flow answers, labelled
                                                     # file answers: kind "files", each {status: stored (url, size) | failed (failureReason) | unprocessed (no stored copy)}
inboxos conversations message send <conversationId>   # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply
                                                     #  --aiDraftResolution '{"draftId":"<id>","status":"used"}']
inboxos conversations messages update <conversationId> <messageId> --createdAt <createdAt> --newText <newText>
                                                     # [--newAttachmentPath --newAttachmentPublicUrl --newAttachmentMimeType
                                                     #  --newAttachmentName --newAttachmentSize --removeAttachment]
inboxos conversations message delete <conversationId> <messageId> --createdAt <createdAt>
inboxos conversations resend add <conversationId> <messageId> --createdAt <createdAt>  # Resend a failed message (409 if it did not fail or was delivered)
inboxos conversations attribute add <conversationId> <messageId> --createdAt <createdAt>  # [--liked --hidden]

# Appointment booking link (scope `appointments`; `--send true` also needs `inbox`)
inboxos conversations appointment-booking-link add <conversationId> --calendarId <calendarId>
                                                     # [--inboxId --send --bypassThreadControlLock]
                                                     # Returns {url, expiresAt (24 hours), calendar, messageId};
                                                     # --send true also sends it as a message with a booking button
```

---

### `broadcasts`

```bash
inboxos broadcasts list
inboxos broadcasts get <idOrName>                   # Get broadcast
inboxos broadcasts audience list <idOrName>         # Get broadcast audience (contacts) [--page --perPage]
inboxos broadcasts contacts list <id> --eventType <eventType>  # Recipients by event (message:sent, message:seen, ...); returns total and conversationId
inboxos broadcasts audience-preview                 # Count (total) and list a would-be audience before sending [--inboxIds --channels --contactFilter --page --perPage ...]
inboxos broadcasts create --channel <channel> --subaction <subaction> --schedulesType <schedulesType>
                                                     # Cloud trial Messenger broadcasts: max 60/min and one active at a time
                                                     #   --schedulesAt <schedulesAt> --contactFilter <contactFilter>
                                                     #   [--flowId --templateId --integrationWhatsappId --integrationMessengerId
                                                     #    --templateParams --templateData --buttons --targets --inboxIds --saveAsDraft]
                                                     # templateParams: {"body.1":"Ann","header":"https://..."}; keys come
                                                     #   from `parameters` of the template's get route
                                                     # Either flowId or templateId required (not both); schedulesAt required
                                                     # when schedulesType is "future" and saveAsDraft is not true
inboxos broadcasts update <id> --name <name>        # Rename only — use `draft update` to change the payload
inboxos broadcasts draft update <id>                # Replace a draft's full payload — same fields as `create`
                                                     # (saveAsDraft false schedules it instead of saving as draft)
inboxos broadcasts schedule add <id> --schedulesType <schedulesType>  # [--schedulesAt --sendRatePerMinute] move draft to scheduled
inboxos broadcasts move-to-draft add <id>           # scheduled -> draft (404 unless status is scheduled)
inboxos broadcasts stop add <id>                    # Stop a sending broadcast
inboxos broadcasts resume add <id>                  # [--sendRatePerMinute] Resume a stopped (cancelled) broadcast
inboxos broadcasts resend add <id>                  # Clone a sent/failed broadcast into a new scheduled one
inboxos broadcasts duplicate add <id>               # Copy into a new draft, including targets/audience filter
inboxos broadcasts delete <id>                      # Soft-delete (fails while status is sending)
inboxos broadcasts preview-recurrence               # --recurrence <rule json> [--count]; next run times of a repeat rule
inboxos broadcasts run-groups list <idOrName>       # Repeating broadcast's runs grouped by --groupBy day|week|month [--timezone --limit --cursor]
inboxos broadcasts occurrences list <idOrName>      # Repeating broadcast's slots incl. skipped/missed and why [--from --to --limit --cursor]
inboxos broadcasts skip-occurrence add <id>         # --dates YYYY-MM-DD,... and/or --occurrenceAts <ISO>,...; skip runs without pausing the series
inboxos broadcasts restore-occurrence add <id>      # same flags; undo a skip (422 once a run started, nothing changes)
                                                     # Repeat: --schedulesType recurring --recurrence '{"frequency":"weekly","interval":1,
                                                     #   "weekdays":[1],"timeOfDay":"09:00","timezone":"Asia/Ho_Chi_Minh",
                                                     #   "startsOn":"2026-10-14","end":{"kind":"never"},"excludeDates":["2026-12-25"]}' (weekdays: 0 = Sunday)
```

---

### `flows`

```bash
inboxos flows list                                  # [--page --perPage --active --enableInInbox --name --folderId --startType --integrationWhatsappId --sort]  active defaults to true
                                                     # --enableInInbox true → only flows that can be started from the inbox; each item returns enableInInbox
inboxos flows get <id>                              # Includes its versions
inboxos flows create --name <name>                  # [--folderId --spec --nodes --edges --publish]
                                                     # spec: flow-spec DSL (see `schemas flow-spec`); nodes/edges: raw
                                                     # graph (mutually exclusive with spec); publish: create the first
                                                     # version immediately
inboxos flows update <id>                           # [--name --active --enableInInbox]
inboxos flows delete <id>
inboxos flows duplicate add <id>                    # Copy the draft into a new flow
inboxos flows publish add <id>                      # [--spec | --nodes --edges]  create a version from the draft
inboxos flows validate --spec <spec>                # Compile/validate a flow-spec DSL without publishing
inboxos flows draft update <id>                     # [--spec | --nodes --edges]  overwrite the draft in place
inboxos flows versions list <id>                    # List immutable published versions, newest first
inboxos flows import --fileId <fileId>              # [--folderId]  queue async import of an uploaded flow-export file
inboxos flows export list <id>                      # [--version published|draft]  portable export of the flow (published graph by default)
```

---

### `templates` / `template-installations` / `template-previews` / `template-store` (scope `templates`)

Publish a snapshot of resources as a share link, and install templates shared by others (same tenant only).

```bash
inboxos templates list                              # [--cursor --limit]  templates this workspace published, with active install count; pass `nextCursor` back for the next page (max 100)
inboxos templates get <id>                          # Template with its selection (never the snapshot)
inboxos templates create --name <name> --selection <json> --defaultPermissions <json> --createInstallFolder <bool> --defaultAutoUpdate <bool>
                                                     # selection: {"flows":{"mode":"ids","ids":["…"],"lockedIds":["…"]}} — list ids with `templates selectable-resources`
inboxos templates update <id> ...                   # Same body as create; takes a new snapshot
inboxos templates delete <id>                       # Copies already installed stay (their view-only locks are released)
inboxos templates selectable-resources --category <category>  # [--keyword --cursor --limit]  ids for `selection`
inboxos templates dependencies-preview --selection <json>  # Read only: what saving that selection takes along (includedDependencies, manifests of tags/custom fields/folders/...)
inboxos templates locked-resources --resourceKind <kind> --resourceIds <json>  # Read only: which of those ids (<=200, from the kind's own list) are view-only template copies (editing is refused) and which cannot be deleted
inboxos templates link <id>                         # Share link, enabled flag and expiry, plus templateId + templateKey (the pair a white-label owner enters to make it their default)
inboxos templates share <id> --enabled <bool>       # [--expiresAt <ISO date-time> | null]  omit expiresAt to keep it
inboxos templates rotate-share <id>                 # New link; every earlier link stops working
inboxos templates analytics <id>                    # Installation counts by status and by template version (aggregates only)
inboxos templates installers <id>                   # [--search --cursor --limit]  who installed it: workspace name, installs, oldest version, auto-update, installedAutomatically (a white-label default installed it; that workspace stays unnamed) (publisherRef is opaque)
inboxos templates uninstall-preview <id> <installerId>  # What removing the template from that installer would do (counts by outcome, edited copies listed as `deletedModified`); only if they allowed it
inboxos templates uninstall-installer <id> <installerId>  # Start removing it (202, runs in the background; follow `uninstallState` in `templates installers`): everything the install created is deleted, edited copies included; shared tags/fields/folders and items something else depends on are kept
inboxos template-store list                         # [--categoryId --keyword]  the template store of the token workspace's tenant: `categories` and `templates` with `shareToken` (feed it to `template-previews get` and `template-installations create`) and `shareUrl`; read only
inboxos template-previews get <shareToken>          # Can this link be installed into the token's workspace? (installable / reason) + requiredInboxes / requiredChannels to bind + collisions / collisionSummary (what the install would reuse, create or rename here)
inboxos template-installations create --shareToken <token>  # [--allowDuplicate --inboxBindings <json>]  queue an install → { installationId }; an already installed template is updated in place → { installationId, syncId } (use --allowDuplicate for a separate copy)
                                                     # inboxBindings: {"<templateInboxId>":"<yourInboxId>"} (ids from `template-previews get` / `inboxes list`); an unbound comment automation installs inactive
inboxos template-installations list                 # [--status --activeOnly --cursor --limit]  each item has installSource: manual | tenantDefault (installed automatically by a white-label default)
inboxos template-installations get <id>             # Status, errorCode, warnings; poll until completed / partial / failed
inboxos template-installations resources list <id>  # [--cursor --limit]  what the install created or reused
inboxos template-installations retry <id>           # Re-queue a failed install
inboxos template-installations update <id> --autoUpdate <bool> --publisherUninstallGrant <bool>  # Follow later saves of the template; get shows updateAvailable
inboxos template-installations sync <id>            # Bring the copy to the newest template version → { syncId }; edited copies are backed up first
inboxos template-installations syncs <id>           # Sync history, newest first
inboxos template-installations sync-detail <id> <syncId>  # Status, counts, warnings and backups (ids for restore-backup)
inboxos template-installations uninstall-preview <id>  # What an uninstall would do (counts)
inboxos template-installations uninstall <id>       # Start removing the template here (202, background): everything it created is deleted, edited copies included; follow `uninstallState` with `get`
inboxos template-installations cancel-uninstall <id>  # Take back an uninstall that stopped part-way (partial / failed / skipped): waiting copies are given back and switched on again
inboxos template-installations restore-backup <id> <backupId>  # Put back what a sync overwrote (flows restore into the draft only)
```

---

### `sequences`

```bash
inboxos sequences list                              # [--page --perPage --sort]
inboxos sequences get <id>                          # Includes its steps
inboxos sequences create --name <name>              # [--folderId]  creates an empty sequence
inboxos sequences update <id>                       # [--name --active]
inboxos sequences delete <id>                       # Deletes the sequence and all of its steps
inboxos sequences steps update <id> --order <order>  # Create (omit --stepId) or update (with --stepId) a step
                                                     # [--stepId --delayDays --delayMinutes --delayUnit
                                                     #  --specificDateTime --flowId --isActive --anytime
                                                     #  --sendTimeStart --sendTimeEnd --sendDays]
inboxos sequences step delete <id> <stepId>         # Remove one step from the sequence
inboxos sequences contacts list <id> <stepId> --eventType <eventType>  # Recipients by lifecycle event
                                                     # [--page --perPage]
```

---

### `saved-replies`

```bash
inboxos saved-replies list
inboxos saved-replies get <id>
inboxos saved-replies create --shortcut <shortcut> [--text <text>] [--imageFileIds <ids>]
                                                     # imageFileIds: JSON array of media library image ids
                                                     # (max 10, from `media-library files --fileType image`);
                                                     # text or at least one image is required
inboxos saved-replies update <id> --shortcut <shortcut> [--text <text>] [--imageFileIds <ids>]
                                                     # a flag left out keeps its value: omit --text to
                                                     # keep the text, --imageFileIds to keep the images
                                                     # ([] removes them)
inboxos saved-replies delete <id>
```

---

### `whatsapp`

```bash
inboxos whatsapp templates                          # [--inboxId --integrationWhatsappId --status]
```

---

### `ai-agents`

```bash
inboxos ai-agents list
inboxos ai-agents get <id>
inboxos ai-agents create --name <name> --prompt <prompt> --temperature <temperature>
                                                     #   --maxOutputTokens <maxOutputTokens> --isDefault <isDefault>
                                                     #   --messages <messages> --models <models> --tools <tools>
                                                     # messages: JSON array of {role,content}; models: JSON array of
                                                     # {provider,model} (or {kind:"openaiCompatible",integrationId,model},
                                                     # where integrationId is `data[].id` from `integrations find-by-ai --provider openaiCompatible`)
                                                     # fallback list, first entry preferred; tools: JSON array of tool names
                                                     # [--webSearchAuthorizedDomains --isRichResponse]
inboxos ai-agents update <id>                       # Same fields as create, all optional (partial update)
inboxos ai-agents delete <id>

# Sales persona, goal & chat-based training (scope `automation`)
inboxos ai-agents sales-profile get <id>            # Active sales profile + version counter
inboxos ai-agents sales-profile update <id> --profile <json>
                                                     # Save a full sales profile (source: manual) and bump version
inboxos ai-agents sales-profile propose <id> --instruction <text>
                                                     # Propose a sales profile change from natural language (no profile write; appends training chat messages)
inboxos ai-agents sales-profile apply <id> --profile <json>
                                                     # [--instruction <text> --messageId <id>]  validate & save a proposed profile (source: proposal)
inboxos ai-agents versions list <id>                # [--cursor --limit]  immutable sales profile version history, newest first
inboxos ai-agents sales-profile revert <id> --version <n>
                                                     # Restore version <n> as a new revert version entry
inboxos ai-agents training-messages list <id>       # [--cursor --limit]  training chat messages and proposal cards, newest first
inboxos ai-agents training-messages clear <id>      # Delete all training chat messages (profile & versions stay)
```

---

### `integrations`

```bash
inboxos integrations list                           # List integrations
inboxos integrations get <id>
inboxos integrations status-token-errors            # Channel integrations with failed token refresh
inboxos integrations find-by-ai --provider <provider>  # Get AI provider integration [--integrationId <id>]
                                                     # (claude, deepseek, gemini, muse, openai, openaiCompatible; GET only —
                                                     # PUT/DELETE on the same path collide, see Known command-name collisions)
inboxos integrations update-ai --provider <provider>  # Update AI provider settings (connect the provider first):
                                                     # - claude/deepseek/gemini/muse/openai: --autoReply <true|false>
                                                     # - openaiCompatible: --integrationId <id> [--autoReply --enabled
                                                     #   --name --preset --defaultModel --baseURL --apiKey]
```

---

### `keywords`

```bash
inboxos keywords list                               # List keywords (automated responses) [--type]
inboxos keywords get <id>                           # [--type]  type: inbound|outbound, default inbound
inboxos keywords create --keywords <keywords>       # [--type --conditions --text --flowId --folderId]
                                                     # keywords: JSON array of phrases; text or flowId (not both)
inboxos keywords create --conditions <conditions>   # inbound only, instead of --keywords. JSON array of
                                                     # {"operator","values"}: conditions are ANDed, values ORed
                                                     # operators: is, similarTo, contains, containsWholeWord,
                                                     # beginsWith, endsWith, notContains, matchesRegex,
                                                     # containsPhone|Email|Link|Image|Audio|Video, isThumbsUp (no values)
inboxos keywords update <id>                        # [--type --keywords | --conditions --text --flowId --folderId]
inboxos keywords status update <id> --status <status>  # [--type]  enable/disable without touching other fields
inboxos keywords delete <id>                        # [--type]
```

---

### `triggers`

```bash
inboxos triggers list                               # [--page --perPage]
inboxos triggers get <id>                           # Includes real conditions/actions
inboxos triggers create --name <name>               # [--folderId]  creates an empty trigger
inboxos triggers update <id> --conditions <conditions> --actions <actions>
                                                     # Replaces the full condition/action set — JSON arrays.
                                                     # Action `type`s include setCustomField (O01–O12), startExternalStep (flowId + nodeId from `flows nodes`),
                                                     # pipeline (the Pipelines flow-step actions), and addSequence / removeSequence (sequenceIds from `sequences list`, max 50;
                                                     # they fire no sequence triggers/webhooks); a NEW action that points at a missing record is rejected.
                                                     # One trigger runs at most about 20 times per contact per minute (fixed window); further runs are skipped
inboxos triggers settings update <id>               # [--name --active]  name/active only, conditions untouched
inboxos triggers delete <id>
```

---

### `webhooks`

```bash
inboxos webhooks list
inboxos webhooks get <id>                             # URL, active state and conditions
inboxos webhooks create --name <name> --url <url> --conditions <conditions>
                                                     # conditions: JSON array of event conditions, at least one required
inboxos webhooks update <id> --url <url> --conditions <conditions>  # Full replace; keep a condition's `id` to update it
inboxos webhooks settings update <id>                 # [--name] [--active]
inboxos webhooks delete <id>
inboxos webhooks bulk-delete --ids <ids>
```

---

### `inbound-webhooks`

```bash
inboxos inbound-webhooks list                       # Includes requestCount (all-time accepted requests)
inboxos inbound-webhooks get <id>                   # Config + the secret endpoint URL
inboxos inbound-webhooks create --name <name>       # Inactive; returns the endpoint URL
inboxos inbound-webhooks update <id> --inboxResolution <json> --identifiers <json> --fieldMappings <json> --actions <json>
                                                     # Full replace; needs an inbox, >=1 identifier (channelUserId|phone|email|fullName, searched in that order) and >=1 mapping. JSON paths are stored as `$.…`. See `inbound-webhook-channels list`
inboxos inbound-webhooks settings update <id>       # [--name] [--active]  activating needs a complete config (inbox, identifier, mapping)
inboxos inbound-webhooks regenerate-token add <id>  # New URL; the old one stops working
inboxos inbound-webhooks preview-mapping --payload <json> --inboxResolution <json> --identifiers <json> --fieldMappings <json>
                                                     # Dry run of a sample payload; shows contactLookup; writes nothing
inboxos inbound-webhooks requests list <id>         # [--status --page --perPage]  delivery log, 30 days
inboxos inbound-webhooks request get <id> <requestId>   # [--includePayload true]
inboxos inbound-webhooks delete <id>
inboxos inbound-webhooks bulk-delete --ids <ids>
inboxos inbound-webhook-channels list               # Per-channel inbox identifiers, example paths and creationIdentities
```

---

### `error-logs`

```bash
inboxos error-logs list                             # [--page --perPage --sort --keyword]
```

---

### `ads`

```bash
inboxos ads conversion-rules                        # List Ads conversion rules
inboxos ads create-conversion-rule --event <event> --conversionType <conversionType>
inboxos ads find-by-conversion-rules <id>           # Get conversion rule
inboxos ads update-conversion-rule <id>             # Update; `enabled` also enables/disables the rule
inboxos ads delete-conversion-rule <id>
inboxos ads funnel                                  # Get ad conversion funnel
inboxos ads funnel-timeseries                       # Get daily ad conversion funnel
inboxos ads capi-delivery                           # Get Conversions API delivery status
inboxos ads conversions-export                      # Export conversion rows [--allChannels]
inboxos ads referral-ads                            # List ads contacts recently came from [--search --limit]
inboxos ads referral-stats                          # Contacts and conversions per ad [--from --to --tz --channel --limit]
inboxos ads ad-accounts list <channel>               # List channel ad accounts
inboxos ads analytics-overview                      # Get ad analytics overview
inboxos ads analytics-timeseries                    # Get daily ad analytics
inboxos ads find-by-conversions <id>                # Get Ads conversion event
inboxos ads custom-audiences                        # List custom audiences [--adAccountId]
inboxos ads retarget-audiences                      # Sync retarget audience

# Messaging ad campaigns
inboxos ads campaigns                               # List messaging ads
inboxos ads create-campaign                         # Create messaging ad
inboxos ads campaigns-retry <id>                    # Resume messaging ad creation
inboxos ads campaigns-publish <id>                  # Publish messaging ad
inboxos ads campaigns-pause <id>                    # Pause published messaging ad
inboxos ads find-by-campaigns <id>                  # Delete messaging ad campaign/ad set/ad
inboxos ads campaigns-insights                      # Get messaging ad insights (POST, adIds up to 500)
inboxos ads campaigns-ad-accounts <channel> <integrationId>  # List integration ad accounts
inboxos ads find-by-campaigns-ad-accounts <adAccountId>      # Get ad account details
inboxos ads campaigns-upload-video                  # Upload campaign video
inboxos ads campaigns-videos-status <videoId>       # Get campaign video status
inboxos ads campaigns-messenger-pages               # List Messenger pages (whatsapp channel only)
inboxos ads campaigns-prerequisites                 # Check messaging ads prerequisites
inboxos ads connections                             # List messaging-ads connections for channel
inboxos ads find-by-connections <channel> <integrationId>    # Disconnect messaging ads connection
```

---

### `ai-files`

```bash
inboxos ai-files list                               # List AI knowledge-base files
inboxos ai-files get <id>
inboxos ai-files create --name <name>               # [--file --url] (exactly one required); max 25 MB; --url snapshots once (public Google Docs/Sheets/Slides exported)
inboxos ai-files delete <id>
inboxos ai-files search --query <text>             # [--agentId | --fileIds <json>] (exactly one) [--limit --similarityThreshold --expectedText]; full token
inboxos ai-files chunks list <id>                  # [--limit --cursor --fromChunkIndex]; document order; repeat with nextCursor until null
inboxos ai-files reindex <id>                      # [--chunkingConfig <json>] full token; 409 if a run is active and parameters are sent; poll `ai-files get` until processingRun is success/error
```

---

### `ai-functions`

```bash
inboxos ai-functions list
inboxos ai-functions get <id>
inboxos ai-functions create --name <name>
inboxos ai-functions update <id>
inboxos ai-functions delete <id>
```

---

### `ai-mcp-servers`

```bash
inboxos ai-mcp-servers list
inboxos ai-mcp-servers get <id>
inboxos ai-mcp-servers create --name <name> --url <url>
inboxos ai-mcp-servers update <id>
inboxos ai-mcp-servers delete <id>
```

---

### `ai-providers`

```bash
inboxos ai-providers get-defaults                     # Classify + LLM fallback lists
inboxos ai-providers update-defaults --llmModels '[{"provider":"openai","model":"gpt-5"}]'
inboxos ai-providers list-models --provider openai    # Real model ids from the provider
inboxos ai-providers list-models --integrationId <id> # OpenAI-compatible connection
inboxos ai-providers health                           # Which providers the chain currently skips
inboxos ai-providers test-connection --provider openai # Probe now, overwrite the health state
```

The two default lists are what every AI feature falls back to. `list-models`
asks the connected provider live (cached five minutes, never stored); if it
lists nothing, type a model id yourself. `health` reports why a provider is
skipped (rejected key, or three failures in 15 minutes) and `test-connection`
sends one cheap request and records the result.

---

### `analytics`

All commands take a time range (`--from --to --timezone`); several also take `--granularity`.

The contact, conversation, message and bot-message commands (everything except the flow, broadcast, sequence, MAC, reflink, magic-link and comment-automation stats) can be narrowed with repeatable `--channels <channel>` and `--inboxIds <id>` flags (for example `--channels messenger --channels whatsapp`); omit them for all channels and integrations. Get the ids and channels from `inboxos analytics filter-options`.

```bash
inboxos analytics filter-options                  # Inboxes (ids, channels, status) to filter by
inboxos analytics contact-counts-per-day
inboxos analytics new-contact-counts-per-day
inboxos analytics blocked-contacts-per-day
inboxos analytics blocked-contacts-count
inboxos analytics new-contacts-count
inboxos analytics contacts-count
inboxos analytics active-contacts-count
inboxos analytics contacts-by-dimension --dimension <country|channel|source|language>   # [--metric <new|total>]
inboxos analytics messages-by-admin
inboxos analytics human-agent-stats               # Per agent: messages, contacts, assignments + avg response / first-response seconds (raw and within working hours; null when no data or no schedule)
inboxos analytics agent-response-series           # Per agent per day (YYYY-MM-DD in --timezone): the same four averages + reply counts
inboxos analytics conversation-handoffs
inboxos analytics conversation-followups
inboxos analytics conversation-archived
inboxos analytics conversation-assigned
inboxos analytics conversation-assigned-by-admin
inboxos analytics unique-conversations-by-admin
inboxos analytics bot-messages-by-result             # [--granularity]
inboxos analytics bot-messages-with-response          # [--granularity]
inboxos analytics bot-messages-no-response            # [--granularity]
inboxos analytics bot-messages-ai-providers
inboxos analytics messages-by-sender                  # [--granularity]
inboxos analytics broadcasts-stats <broadcastId>       # Get broadcast stats
inboxos analytics sequences-steps-stats <sequenceId> <stepId>  # Get sequence step stats
inboxos analytics mac-active-count                    # No time range — current billing period
inboxos analytics flows-stats <flowId>                # Get flow analytics
inboxos analytics reset-flow-stats <flowId>           # Reset flow analytics
inboxos analytics magic-links-stats --linkId <linkId>
inboxos analytics magic-links-contacts --linkId <linkId>
inboxos analytics ref-links-stats --linkId <linkId>
inboxos analytics ref-links-contacts --linkId <linkId>
# Comment automation stats — any channel's automation id (fb/ig/threads/tiktok)
inboxos analytics comment-automation-replies --automationId <id>        # Replies sent per day (--from --to: ISO with offset)
inboxos analytics comment-automation-user-comments --automationId <id>  # [--keyword] [--page --perPage]
inboxos analytics comment-automation-bot-replies --automationId <id>    # [--keyword] [--page --perPage]
inboxos analytics comment-automation-errors --automationId <id>         # Failed replies (kept 30 days)
inboxos analytics comment-automation-contacts --automationId <id> --eventType <eventType>  # No time range
```

---

### `appointment-calendars`

```bash
inboxos appointment-calendars list
inboxos appointment-calendars get <id>
inboxos appointment-calendars create --name <name>
inboxos appointment-calendars update <id>
inboxos appointment-calendars active update <id> --active <active>
inboxos appointment-calendars duplicate add <id>
inboxos appointment-calendars delete <id>
inboxos appointment-calendars availability list <id> --startDate <startDate> --endDate <endDate> --contactId <contactId>
```

---

### `appointment-external-calendars`

```bash
inboxos appointment-external-calendars list          # Connected Google/Outlook calendars
inboxos appointment-external-calendars delete <integrationId>  # Disconnect
```

---

### `appointment-reminders`

```bash
inboxos appointment-reminders list                   # [--page --perPage --status]
```

---

### `appointments`

```bash
inboxos appointments list                            # [--calendarId --tab --search --page --perPage]
inboxos appointments get <id>
inboxos appointments create --calendarId <calendarId> --contactId <contactId> --startAt <startAt> --inviteeTimezone <inviteeTimezone>
                                                       # [--conversationId --inboxId]  (book appointment)
                                                       # --inboxId (needs --conversationId) also sends the calendar's confirmation flow
inboxos appointments cancel add <id>
inboxos appointments delete <id>
```

---

### `bot-simulator`

```bash
inboxos bot-simulator link --webchatId <webchatId> --websiteUrl <websiteUrl>  # { url } — preview link for a website + webchat
```

---

### `capabilities`

```bash
inboxos capabilities list                            # [--include --channel]  Discover workspace ids/names and channel flow policy
```

---

### `schemas`

```bash
inboxos schemas flow-spec                            # JSON Schema for the flow-spec DSL
```

---

### `comment-automations`

Any channel's comment automation id (fb/ig/threads/tiktok).

```bash
inboxos comment-automations accounts --type <messenger|instagram|instagramFacebook|threads|tiktok>  # Accounts an automation can be scoped to (pass one's inboxId on create/update)
inboxos comment-automations missed-comment-run add <id>    # Process missed comments (last 7 days, single-post automations)
inboxos comment-automations missed-comment-runs list <id>  # { inProgress } — poll until false
inboxos comment-automations moderation-logs list <id> [--from <iso>] [--to <iso>] [--action hide|delete] [--source rule|ai] [--page --perPage]  # Comments hidden/deleted and why (rule + keyword, or AI categories + reason)
inboxos comment-automations moderation-summary list <id> [--from <iso>] [--to <iso>] [--action hide|delete] [--source rule|ai]  # { total, hidden, deleted, byRule, byAI, failed, pending }
```

AI moderation itself is configured on the automation: `hideComments.aiModeration` (`enabled`, `aiAgentId` from `ai-agents list`, `categories`, `instruction`, `action`) on `fb-comments` / `ig-comments` / `threads-comments` / `tiktok-comments` create/update.

---

### `contact-scans`

```bash
inboxos contact-scans status --inboxId <inboxId>     # Latest Automatic Customer Scan status for inbox
inboxos contact-scans list                           # [--page --perPage]
inboxos contact-scans create --inboxId <inboxId> --scanFromAt <scanFromAt>
inboxos contact-scans cancel --inboxId <inboxId>    # Cancel running Automatic Customer Scan for inbox
```

---

### `coupon-topics` / `coupons`

```bash
inboxos coupon-topics list                           # [--page --perPage]
inboxos coupon-topics get <id>
inboxos coupon-topics create --name <name>
inboxos coupon-topics update <id>
inboxos coupon-topics archive add <id>
inboxos coupon-topics unarchive add <id>
inboxos coupon-topics delete <id>
inboxos coupons list                                 # [--topicId --status --usage --keyword --page --perPage]
inboxos coupon-topics issue add <id> --contactId <contactId>       # Issue coupon to contact
inboxos coupon-topics mark-used add <id> --contactId <contactId>   # Mark issued coupon as used
inboxos coupon-topics bulk add <topicId> --codes <codes>  # Add coupon codes to a topic
inboxos coupon-imports upload-url --fileName <name> --mimeType text/csv --size <bytes>
inboxos coupon-imports create --topicId <id> --fileId <id>
inboxos coupon-exports create                         # [--topicId --issueStatus --usageStatus --search]
inboxos coupon-exports get <fileId>                   # Poll a CSV export and obtain its download URL
```

Coupons issued to a specific contact are listed via `contacts coupons list <identifier>` (see `contacts` above).
For CSV imports, use `coupon-imports upload-url`, upload the bytes directly to
the returned URL, then call `coupon-imports create`. MCP clients that only
support JSON tool calls should use `coupon-topics bulk add` instead.

`coupons list` also accepts legacy flags `--issueStatus`, `--usageStatus`, and
`--search`; do not send a legacy flag together with its corresponding PDF name.

---

### `dynamic-images`

```bash
inboxos dynamic-images list                          # [--page --perPage --name]
inboxos dynamic-images get <id>
inboxos dynamic-images create --name <name>
inboxos dynamic-images update <id>
inboxos dynamic-images delete <id>
inboxos dynamic-images enabled update <id> --enabled <enabled>
```

---

### `email-topics`

```bash
inboxos email-topics list
inboxos email-topics get <id>
inboxos email-topics create --name <name>
inboxos email-topics update <id>
inboxos email-topics delete <id>
```

---

### `external-webhooks`

```bash
inboxos external-webhooks list
inboxos external-webhooks create --url <url> --event <event>  # [--provider make|n8n]
inboxos external-webhooks delete <id>
```

---

### `facebook-lead-ads`

```bash
inboxos facebook-lead-ads list
inboxos facebook-lead-ads get <id>
inboxos facebook-lead-ads create --pageId <pageId> --formId <formId>
inboxos facebook-lead-ads update <id>
inboxos facebook-lead-ads delete <id>
inboxos facebook-lead-ads pages                      # List eligible Messenger pages
inboxos facebook-lead-ads forms --pageId <pageId>    # List a page's lead forms
```

---

### `marketing-messages`

```bash
inboxos marketing-messages pages                     # List connected Messenger Pages
inboxos marketing-messages ad-accounts               # List ad accounts (needs Marketing Messages connected in the web app)
inboxos marketing-messages list-campaigns
inboxos marketing-messages get-campaign <id>         # Status plus delivery counts and errors
inboxos marketing-messages create-campaign --pageId <pageId> --adAccountId <act_id> --name <name> --budgetType <daily|lifetime> --budgetMajorUnits <n> --targetType <optIn|customAudience> --content <json>
inboxos marketing-messages update-campaign <id>      # Content is locked after the first message is sent
inboxos marketing-messages delete-campaign <id>      # Deletes the Meta campaign first
inboxos marketing-messages campaigns-stop <id>
inboxos marketing-messages campaigns-resume <id>
inboxos marketing-messages campaigns-send <id>       # Only for campaigns in status notSent
inboxos marketing-messages list-audiences [--adAccountId] [--pageId] [--readyOnly]
inboxos marketing-messages audiences-live            # Live size and readiness
inboxos marketing-messages create-audience --adAccountId <act_id> --pageId <pageId> --name <name> --headers <json> --rows <json>
inboxos marketing-messages audiences-rows <id> --headers <json> --rows <json>
inboxos marketing-messages delete-audience <id>
inboxos marketing-messages statistics [--adAccountId] [--since] [--until] [--search] [--page] [--perPage] [--sort] [--order]  # Meta insights per campaign + page totals (default: last 30 days)
```

These operations are not in the MCP default tool set; reach them through `search_tools` / `call_tool`.

---

### `fb-comments`

```bash
inboxos fb-comments list
inboxos fb-comments get <id>
inboxos fb-comments create
inboxos fb-comments update <id>
inboxos fb-comments delete <id>
inboxos fb-comments bulk-delete --ids <ids>
inboxos fb-comments facebook-posts                   # List eligible Facebook posts [--inboxId]
```

---

### `folders`

```bash
inboxos folders list --folderType <tag|customField>  # [--parentId]
inboxos folders create --name <name> --folderType <tag|customField>  # [--parentId]
inboxos folders update <id> --name <name>
inboxos folders delete <id>
```

---

### `google-ads`

Read-only (scope `ads`); recording conversions, retrying and connecting stay in the Google Ads settings UI.

```bash
inboxos google-ads stats --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # Conversion statistics [--tz --channel --conversionActionId]
inboxos google-ads events                            # List conversion events [--status --channel --conversionActionId --since --until --page --perPage]
inboxos google-ads connection                        # Connection status, consent and synced conversion actions
```

---

### `ig-comments`

```bash
inboxos ig-comments list
inboxos ig-comments get <id>
inboxos ig-comments create
inboxos ig-comments update <id>
inboxos ig-comments delete <id>
inboxos ig-comments bulk-delete --ids <ids>
inboxos ig-comments instagram-media --variant <instagram|facebook>  # List eligible media [--inboxId]
```

---

### `ig-stories`

```bash
inboxos ig-stories list                              # [--trigger <storyReply|storyMention>]
inboxos ig-stories get <id>
inboxos ig-stories create                            # --trigger storyReply (default, replies to your story) | storyMention (tagged in their story)
inboxos ig-stories update <id>                       # trigger is fixed at creation
inboxos ig-stories delete <id>
inboxos ig-stories bulk-delete --ids <ids>
inboxos ig-stories instagram-stories --variant <instagram|facebook>  # List eligible stories [--inboxId]
```

---

### `inboxes`

```bash
inboxos inboxes list                                 # Connected inboxes; use `id` as `inboxId` elsewhere
inboxos inboxes update <id> --markReadOnOutbound <true|false>
```

---

### `instagram-channels`

```bash
inboxos instagram-channels list|get <id>
inboxos instagram-channels settings list <id>         # Welcome flow, ice breakers, persistent menu
inboxos instagram-channels settings update <id>       # Full replace; pushes to Instagram
inboxos instagram-channels settings edit <id>         # PATCH: only the fields you send
inboxos instagram-channels delete <id>                # Disconnect the account (works after the trial ends)
```

---

### `place-categories` / `place-locations` (scope `places`)

Places Near Me: business locations customers can find near them. Categories group locations; a lower `rank` is higher priority.

```bash
inboxos place-categories list                        # includes locationCount per category
inboxos place-categories get <id>
inboxos place-categories create --name <name>        # [--rank <n>] (integer >= 1, default 10)
inboxos place-categories update <id>                 # Partial (PATCH) [--name --rank]
inboxos place-categories delete <id>                 # returns uncategorizedLocationCount

inboxos place-locations list                         # [--name --page --perPage]
inboxos place-locations get <id>
inboxos place-locations create --name <name> --latitude <lat> --longitude <long>  # [--categoryId <id>]
inboxos place-locations update <id>                  # Partial (PATCH) [--name --latitude --longitude --categoryId]; categoryId null clears it
inboxos place-locations delete <id>
```

Latitude is -90..90 and longitude -180..180 (numbers). Get `categoryId` from `place-categories list`.

---

### `magic-links`

```bash
inboxos magic-links list                              # [--keyword]
inboxos magic-links get <id>
inboxos magic-links create --name <name> --url <url>
inboxos magic-links update <id>
inboxos magic-links delete <id>
```

Click stats: `inboxos analytics magic-links-stats --linkId <id>`.

---

### `master-agent`

```bash
inboxos master-agent send-message --message "<task description>"    # [--sessionId]; runs one agent turn, returns the session
inboxos master-agent get-session <sessionId>                          # Poll until status is completed/failed; pendingActions included
inboxos master-agent list-sessions                                    # Your own sessions, newest first [--cursor --limit]
inboxos master-agent count-pending-actions                            # Approvals waiting in your sessions (launcher badge)
inboxos master-agent get-config                                       # Read the agent configuration
inboxos master-agent update-config --enabled --autoApproveDiff        # Write it (--llmModels/--classifyModels/--prompt)
inboxos master-agent confirm-pending-action <actionId>                # Approve: executes the stored call with your identity
inboxos master-agent reject-pending-action <actionId>                 # Reject: the call never runs
```

The agent operates the workspace through the public API itself. Actions the
spec marks as needing approval become rows in `pendingActions[]` — nothing
executes until a human confirms one. Times are read as `Asia/Saigon`.
`send-message` accepts `--context` (`{"page":"flows","resource":"flow","id":"..."}`)
so "this flow" resolves without a follow-up question. An empty model list
inherits the workspace defaults (`ai-providers get-defaults`).

---

### `media-library`

```bash
inboxos media-library folders                        # List (GET) / create (POST) folders (names collide, see note)
inboxos media-library find-by-folders <folderId>      # Rename (PUT) / delete+contents (DELETE), collide, see note
inboxos media-library files-upload-url --fileName <fileName> --mimeType <mimeType>  # Get presigned upload URL
inboxos media-library files                           # List (GET) / register uploaded file (POST), collide, see note
                                                     # list: [--fileType image] to return images only
inboxos media-library find-by-files <fileId>          # Get (GET) / delete (DELETE) file, collide, see note
inboxos media-library files-favourite <fileId> --isFavourite <isFavourite>
inboxos media-library files-access <fileId>           # Record file access
inboxos media-library files-move --fileIds <fileIds>  # [--folderId]
```

---

### `inboxes` AI hand-over (Meta Business AI, scope `integrations`)

```bash
inboxos inboxes settings list <inboxId>                  # AI hand-over settings + apply-to-all status (applyToAll)
inboxos inboxes settings update <inboxId> --enabled --scheduleEnabled --timeRanges --gotoFlowId --returnMessage --pauseBotWaitingForStaff
inboxos inboxes settings edit <inboxId>               # PATCH AI hand-over: only the fields you send, e.g. --enabled false
inboxos inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --dryRun        # Count only
inboxos inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --confirmCount <n>
inboxos inboxes retry add <inboxId>                      # Retry the latest apply-to-all
inboxos inboxes history list <inboxId>                   # [--page --perPage]
```

### Conversation thread control (scope `inbox`)

```bash
inboxos conversations thread-control add <id> --contactInboxId <id> --action take|release|pass|sync [--targetRole ai_agent|ctwa|customer_service|escalation|marketing|utility] [--metadata <note>]
# --action sync only refreshes the stored thread owner from the channel
# --targetRole is for pass only (omit it, or escalation, to hand over to the escalation partner)
# --metadata is a note (max 2000 chars) delivered verbatim to the receiving app, for take and pass only
```

### `ai-pause` / `ai-drafts` (scopes `inbox` and `settings`)

```bash
# Conversations (scope inbox). "Is the AI allowed to reply right now, and why not?"
inboxos conversations ai-pause list <conversationId>        # state + raw pause columns, one conversation
inboxos conversations ai-pause update <conversationId> --mode indefinite
inboxos conversations ai-pause update <conversationId> --mode timed --durationMinutes 60
inboxos conversations ai-pause update <conversationId> --mode timed --pausedUntil 2026-10-05T17:00:00Z
inboxos conversations ai-pause update <conversationId> --mode timed --untilEndOfDay true   # 23:59:59, workspace timezone
inboxos conversations ai-pause delete <conversationId>      # resume: clears the pause, wins over channel/workspace defaults
inboxos conversations ai-pause-states --conversationIds '["1","2"]'   # bulk, keeps the requested order (max 100)

# One channel's overrides (scope settings); null clears a field back to inherited
inboxos inboxes ai-pause list <inboxId>                     # effective settings + source inherited|channel + overrides
inboxos inboxes ai-pause update <inboxId> --defaultMode paused --staffReplyAutoPauseMinutes 45
inboxos inboxes ai-pause update <inboxId> --workingHoursId null
inboxos inboxes ai-pause delete <inboxId>                   # clear every override

# Workspace-wide settings and the kill switch (scope settings)
inboxos ai-pause workspace-settings get
inboxos ai-pause workspace-settings update --staffReplyAutoPauseEnabled --staffReplyAutoPauseMinutes --workingHoursId --scheduleDirection --defaultMode
inboxos ai-pause kill-switch                                # who turned it on, when, why
inboxos ai-pause kill-switch-enable --reason "maintenance"  # stops EVERY AI agent of the workspace
inboxos ai-pause kill-switch-disable

# Drafts the AI produced while it was not allowed to reply (scope inbox)
inboxos ai-drafts list --conversationId <id> [--limit 20]    # pending only, newest first
inboxos ai-drafts latest --conversationId <id>
inboxos ai-drafts generate --conversationId <id> [--triggerMessageId <messageId>]
inboxos ai-drafts update <draftId> --status used --sentMessageId <messageId>
inboxos ai-drafts update <draftId> --status edited --sentMessageId <messageId>
inboxos ai-drafts update <draftId> --status skipped --skipReason dismissed
# Prefer `--aiDraftResolution` on `conversations message send` / `contacts message send`
# when sending a draft: it links the created message id atomically before staff-reply skipping.
```

### `workspace` settings (scope `settings`)

```bash
inboxos workspace settings get                       # Get workspace settings
inboxos workspace settings update --defaultReply --defaultReplyFrequency --smartResponseDelaySeconds --capiLimitedDataUse --logo
                                                    # also --targetCountry --language --timezone --brandColor --developmentMode
                                                    # also --autoReplyUnrepliedEnabled --autoReplyUnrepliedWindowHours (1-168) --defaultBotEnabled
```

### `whatsapp` calls (scope `integrations`)

```bash
inboxos whatsapp calls                              # [--activity --inboxId --agentUserId --cursor]
inboxos whatsapp calls-recording <id>               # 15-minute signed playback URL
inboxos whatsapp calls-transcript <id>
inboxos whatsapp calls-summary <id>
inboxos whatsapp calls-summary-providers            # Connected AI providers for a summary
inboxos whatsapp calls-summary-generate <id> [--provider <provider>]  # Write/replace the AI summary; provider optional when only one is connected
inboxos whatsapp templates-catalog-products         # [--keyword] Meta Catalog product search
inboxos whatsapp-channels sync add <id>             # Sync WhatsApp templates from Meta
inboxos whatsapp-channels dataset update <id> [--datasetId <id>]    # Set the CAPI dataset; omit --datasetId to create one (also instagram/messenger)
inboxos whatsapp-channels test-event-code update <id> --testEventCode <code>         # "" clears it
inboxos whatsapp-channels capi delete <id>                       # Disconnect CAPI (also instagram/messenger)
inboxos whatsapp-channels test-event add <id> --messagingId <id>
```

### `channel-integrations`

```bash
inboxos channel-integrations list                    # [--channel] Connected WhatsApp/Messenger/Instagram/Zalo/TikTok channels
inboxos whatsapp-channels list|get <id>              # Same data per channel; also instagram-channels, tiktok-channels
inboxos whatsapp-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
inboxos whatsapp-channels routing-roles list <id>    # This app's Conversation Routing roles as last checked (null = never)
inboxos whatsapp-channels routing-roles sync <id>    # Ask Meta again (GET routing_roles) and store the answer
inboxos whatsapp-channels payment-settings list <id>   # Whether Pix payment-request buttons are sent with redirect (APPSWITCH)
inboxos whatsapp-channels payment-settings update <id> --pixRedirectEnabled <true|false>   # Only after Meta has onboarded the business
```

### `messenger-channels`

```bash
inboxos messenger-channels list
inboxos messenger-channels get <id>
inboxos messenger-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
inboxos messenger-channels tag-sync update <id> --enabled <enabled>
inboxos messenger-channels settings list <id>         # Welcome flow, persistent menu, personas, ice breakers
inboxos messenger-channels settings update <id>       # Full replace; pushes to Facebook
inboxos messenger-channels settings edit <id>         # PATCH: only the fields you send; personas take {name, profilePictureUrl}
inboxos messenger-channels delete <id>                # Disconnect the Page (works after the trial ends)
```

---

### `messenger-personas`

```bash
inboxos messenger-personas list                       # Personas across every connected page
```

---

### `leaderboards`

```bash
inboxos leaderboards list                              # [--status --platform --keyword --page --perPage] with live counters + per-status summary
inboxos leaderboards get <id>
inboxos leaderboards default-rules --platform <platform>   # Recommended scoring rules to start `create` from
inboxos leaderboards telegram-chats --inboxId <id>     # Telegram groups/channels (bot is admin) for scope.telegramChatIds
inboxos leaderboards create --name <name> --platform <platform> --startsAt <iso> --endsAt <iso>   # Draft; --inboxId from `inboxes list` (--minigameId for gamification)
inboxos leaderboards update <id>
inboxos leaderboards delete <id>                       # Draft, paused or finished only
inboxos leaderboards publish add <id>                  # Draft → active (starts scoring)
inboxos leaderboards pause add <id>
inboxos leaderboards start add <id>                    # Resume a paused leaderboard
inboxos leaderboards finish add <id>                   # Freeze scores (also automatic at endsAt)
inboxos leaderboards reset-point add <id>              # Danger: every score → 0 (active only)
inboxos leaderboards top list <id>                     # [--limit] current top N with names
inboxos leaderboards view-link list <id>               # [--contactId] public page URL (signed for that contact when given)
inboxos leaderboards export add <id>                   # Queue participants CSV → fileId
inboxos leaderboards find-by-exports <fileId>          # Export status + downloadUrl
inboxos leaderboards trigger-reward add <id>           # Send the reward flow to the top N (finished only, once)
inboxos leaderboards participants list <id>            # [--keyword --filter top10|top50|banned]
inboxos leaderboards adjust add <id> <contactId> --delta <n> --reason <text>
inboxos leaderboards ban add <id> <contactId>          # [--reason]
inboxos leaderboards unban add <id> <contactId>        # [--reason]
inboxos leaderboards reset <id> <contactId>            # One participant's score → 0
inboxos leaderboards history list <id> <contactId>     # Score changes during the campaign (anti-cheat)
inboxos leaderboards audit-log list <id>               # Manual adjustments, resets, bans
```

---

### `mini-apps` (scope `mini-apps`)

Mini Apps are WhatsApp Flow forms (Flow JSON 7.3) with a public web link for any channel. `customFieldMappings` (`{ "<input name>": "<custom field id>" | null }`) saves answers submitted through the link to the contact's custom fields; a new `flowJson` keeps existing mappings by input name.

```bash
inboxos mini-apps list                                 # [--name --page --perPage]
inboxos mini-apps get <id>                             # Flow JSON, validation issues, public URL, WhatsApp publications
inboxos mini-apps flow-json <id>                       # Only the WhatsApp Flow JSON (same as the dashboard's Copy JSON)
inboxos mini-apps validate --flowJson <json>           # Check Flow JSON against Meta's rules without saving
inboxos mini-apps create --name <name>                 # [--flowJson <json> --customFieldMappings <json>]; no --flowJson = one-screen starter
inboxos mini-apps update <id>                          # [--name --enabled --flowJson --customFieldMappings]
inboxos mini-apps delete <id>                          # [--deleteWhatsappFlows] also deletes draft Flows / deprecates published ones on Meta; returns each Flow's outcome
inboxos mini-apps bulk-delete --ids <ids>              # [--deleteWhatsappFlows]
inboxos mini-apps duplicate <id>                       # Copy as "<name> - Copy" (answers and WhatsApp publications are not copied)
inboxos mini-apps publish-whatsapp <id> --integrationWhatsappId <id>   # Push and publish at once; id from `whatsapp-channels list`
inboxos mini-apps whatsapp-draft push <id> --integrationWhatsappId <id>      # Push to WhatsApp as a DRAFT (not published); refused while the Flow is live on that number — use publish-whatsapp to update it
inboxos mini-apps whatsapp-preview <id> --integrationWhatsappId <id>         # Meta's temporary preview link (draft or published)
inboxos mini-apps whatsapp-draft publish <id> --integrationWhatsappId <id>   # Publish the draft exactly as previewed
inboxos mini-apps whatsapp-draft delete <id> <integrationWhatsappId>         # Delete the draft from Meta; a Flow live there (by Meta's current status) is refused and never deprecated. Returns `deleted` or `missing`
inboxos mini-apps submissions list <id>                # Answers from the public link (uploaded files as public URLs)
```

---

### `minigames`

```bash
inboxos minigames list                                # [--page --perPage]
inboxos minigames get <id>
inboxos minigames create --name <name> --type <type>
inboxos minigames update <id>                          # Full replace (PUT) / partial (PATCH) collide, see note
inboxos minigames delete <id>
inboxos minigames bulk-delete --ids <ids>
inboxos minigames enabled update <id> --enabled <enabled>
inboxos minigames plays list <id> --contactId <contactId>   # Contact's play records
inboxos minigames players list <id>                    # Contacts who played, with counts/prizes
```

---

### `polls` (scope `polls`)

```bash
inboxos polls list                                    # Newest first, each with votesCount
inboxos polls get <id>                                # Poll with candidates and per-candidate votesCount
inboxos polls create --name <name> --startsAt <iso> --endsAt <iso> --candidates <json>   # 2-10 candidates; [--afterVoteFlowId <id>] from `flows list`
inboxos polls update <id>                             # Partial (PATCH); send candidate ids to keep their votes, omitted candidates are deleted with their votes
inboxos polls delete <id>
inboxos polls bulk-delete --ids <ids>
inboxos polls links list <id>                         # omnichannelUrl + one deep link per connected voting inbox
inboxos polls analytics list <id>                     # Vote totals, gender split, per-candidate votes and percentages
```

---

### `pipelines` (scope `pipelines`)

CRM kanban boards: pipelines hold ordered stages, custom fields and items (one per contact deal, ticket or card).

```bash
inboxos pipelines list                                 # Pipelines with item counts
inboxos pipelines get <id>                             # Stages (left to right) and custom fields
inboxos pipelines create --type <opportunity|ticket|custom> --name <name>
inboxos pipelines update <id>                          # [--name --referenceName --currency <code|null> --settings <json>]; follows the workspace default currency until `--currency` sets its own, `null` follows it again
inboxos pipelines duplicate <id>                       # Structure only, no items
inboxos pipelines delete <id>                          # With all its stages and items
inboxos pipelines stage add <id> --name <name>         # [--description --textColor --backgroundColor]
inboxos pipelines stages update <id> <stageId>         # [--name --description --textColor --backgroundColor]
inboxos pipelines stages reorder <id> --stageIds <json>
inboxos pipelines stage delete <id> <stageId>          # [--moveItemsToStageId]; >2000 items runs in the background
inboxos pipelines fields list <id>                     # Custom fields in display order
inboxos pipelines field add <id> --name <name> --referenceName <ref> --type <type>  # [--required]
inboxos pipelines items list <id>                      # [--stageId --status --priority --assigneeMemberId (comma lists) --fieldConditions <json> --contactId --search --sort --direction --limit --cursor]
inboxos pipelines stage-totals <id>                    # Item count and value per stage; same filters as items list
inboxos pipelines item add <id> --contactId <id> --title <title>  # [--value --priority --stageId --dueDate --idempotencyKey]
inboxos pipelines item move <id> <itemId> --stageId <id>
inboxos pipelines item transfer <id> <itemId> --destinationPipelineId <id>
inboxos pipelines comments list <id> <itemId>          # Newest first, 100 per page [--cursor]
inboxos pipelines comment add <id> <itemId> --text <text>
inboxos pipelines attachment add <id> <itemId> --mediaLibraryFileId <id>  # One file per call; upload with mediaLibrary first (needs `media` + `pipelines` scopes)
inboxos pipelines attachment delete <id> <itemId> <mediaLibraryFileId>  # Detaches only; the file stays in the media library
inboxos pipelines stats <id> --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # [--timezone]
inboxos contacts pipeline-items list <identifier>      # A contact's items across pipelines
```

---

### `orders`

```bash
inboxos orders list                                    # [--status --source --paymentStatus --fulfillmentStatus --contactId --from --to --keyword --page --perPage]
inboxos orders export                                  # The same filters as list, as one CSV (up to 5000 rows)
inboxos orders get <id>                                # Lines, totals and status history
inboxos orders create --items <json>                   # From product ids [--paymentMethod cod|stripe|paypal --contact --customerName --customerPhone --shippingAddress --note]
inboxos orders payment-link add <id>                   # Stripe/PayPal page to pay a pending online order; send `url` to the customer
inboxos orders accept <id>                             # pending → accepted; an online order only once paid [--message, sent to the customer]
inboxos orders ship <id>                               # accepted → shipped [--message]
inboxos orders conclude <id>                           # → completed; COD becomes paid [--message]
inboxos orders cancel <id>                             # [--message as the reason] puts stock back; refunds an online payment first
inboxos orders delete <id>                             # Puts stock back unless completed/cancelled; an open order paid online must be cancelled instead
```

An order paid online (`--paymentMethod stripe|paypal`, needs `--contact`) waits
30 minutes for its payment and is cancelled if none comes; nothing about it is
announced until it is paid.

While the store source is Shopify or WooCommerce, `orders list` shows the
orders mirrored from that store (`source: shopify` or `woocommerce`, with
`externalName` such as `#1004`, fulfillment and tracking); they are read-only
here — accept/ship/conclude/cancel/delete answer `externalStoreManaged`.

---

### `shopify` (scope `ecommerce`)

```bash
inboxos shopify get                                    # The connected store, its last sync and counts, or connected: false (never a credential)
inboxos shopify create --authKind token --shopDomain <store.myshopify.com> --accessToken <shpat_…> --apiSecret <secret>
inboxos shopify create --authKind clientCredentials --shopDomain <store.myshopify.com> --clientId <id> --clientSecret <secret>
inboxos shopify sync [--scope all|products|orders]     # Queue a sync; poll `shopify get` until syncStatus is succeeded or failed
inboxos shopify delete                                 # Disconnect: remove the webhooks, switch the store back to its own catalog
```

Connecting checks the credentials, subscribes the store's webhooks, stores the
credentials encrypted and queues a full sync (products, discount codes, the
last 60 days of orders). Then switch the store to it with `inboxos ecommerce
settings update --general '{"storeSource":"shopify"}'`; choose the checkout with
`--checkout '{"externalCheckoutMethod":"webCheckout"}'` (or `inApp`). Shopify
products, categories, vendors and discount codes are read-only here — a
product's `status` included, which follows Shopify (`externalStoreManaged`).

---

### `woocommerce` (scope `ecommerce`)

```bash
inboxos woocommerce get                                # The connected store, its last sync and counts, or connected: false (never a credential)
inboxos woocommerce create --siteUrl <https://example.com> --consumerKey <ck_…> --consumerSecret <cs_…>
inboxos woocommerce sync [--scope all|products|orders] # Queue a sync (and turn disabled webhooks back on); poll `woocommerce get`
inboxos woocommerce delete                             # Disconnect: remove the webhooks, switch a WooCommerce store back to its own catalog
```

The keys come from WooCommerce → Settings → Advanced → REST API (Read/Write);
the store must be on `https://` with permalinks not set to Plain. Connecting
checks the keys, registers the store's webhooks (signed with a secret
generated on connect), stores the keys encrypted and queues a full sync
(products, coupons, the last 60 days of orders). Then switch the store to it
with `inboxos ecommerce settings update --general
'{"storeSource":"woocommerce"}'`. With `externalCheckoutMethod: webCheckout`
the web shop creates an unpaid order on WooCommerce and sends the customer to
its payment page; `inApp` places a cash-on-delivery order. Mirrored rows are
read-only here (`externalStoreManaged`).

---

### `payment-providers`

```bash
inboxos payment-providers list                         # Connected Stripe / PayPal accounts (never a key) and whether Stripe Connect is available
inboxos payment-providers connect-link list <provider> # Settings → Integrations page where a super admin connects stripe|paypal
inboxos payment-providers stripe-api-key --secret-key <sk_…> # Connect the store's own Stripe account with its secret key (no Stripe Connect needed)
inboxos payment-providers delete <provider>            # Disconnect stripe|paypal and stop offering it at checkout (refused while open orders need it)
```

Connecting decides which account receives the store's money. Stripe Connect
(OAuth) and PayPal are connected in the browser: give the `connect-link` URL to
a super admin of the workspace. Stripe can also be connected with the store's
own secret key (`stripe-api-key`) — only send a key the store owner gave you;
it is stored encrypted and never returned.

Offer a connected provider at checkout with `inboxos ecommerce settings update
--payments '{"paymentMethods":["cod","stripe"]}'`. PayPal does not take every
currency (not VND).

---

### `open-hours`

```bash
inboxos open-hours list                                # Named schedules for the store and vendors
inboxos open-hours create --name <name> --ranges <json>  # [{"day":1,"from":"09:00","to":"17:00"}]
inboxos open-hours update <id>                         # [--name --ranges]
inboxos open-hours delete <id>                         # Users become always open
```

---

### `ecommerce`

```bash
inboxos ecommerce settings get                         # Store settings (general/payments/shipping/checkout)
inboxos ecommerce settings update                      # [--general <json> --payments <json> --shipping <json> --checkout <json>] partial per group
inboxos ecommerce analytics                            # Sales dashboard [--from YYYY-MM-DD --to YYYY-MM-DD], workspace timezone; today by default
```

---

### `discount-codes`

```bash
inboxos discount-codes list                            # Coupons, newest first [--code --page --perPage]
inboxos discount-codes get <id>                        # With usedCount
inboxos discount-codes generate-code                   # Suggests a free random code
inboxos discount-codes create --code <code> --discountType <percentage|fixedAmount|freeShipping>  # [--discountValue --appliesTo --categoryId --productIds --minimumType --minimumValue --usageLimit --oncePerCustomer --eligibility --customerFilter --startsAt --endsAt --autoApply --isActive]
inboxos discount-codes update <id>                     # Partial (PATCH), checked as a whole code
inboxos discount-codes active update <id> --isActive <isActive>
inboxos discount-codes delete <id>                     # Orders keep the code and amount
inboxos discount-codes validate --code <code> --items <json>  # What it takes off now [--contact --shippingType]; uses nothing up
```

---

### `webshop`

```bash
inboxos webshop link                                   # Shop link signed for a customer [--contact --page cart|categories --productId --vendorId --categoryId]; no --contact = preview link
```

---

### `carts`

```bash
inboxos carts get <identifier>                         # A customer's cart (id:123 / email:… / phone:…), priced like an order
```

---

### `product-categories`

```bash
inboxos product-categories list                        # [--parentId --name] whole tree by default
inboxos product-categories create --name <name>       # [--parentId --rank --imageUrl --isVisible]
inboxos product-categories update <id>                 # [--name --parentId --rank --imageUrl --isVisible]
inboxos product-categories visible update <id> --isVisible <isVisible>  # Show/hide without resending the name
inboxos product-categories delete <id>
```

---

### `product-vendors`

```bash
inboxos product-vendors list                           # With product counts [--name --page --perPage]
inboxos product-vendors create --name <name>           # [--shortDescription --phone --storeAddress --imageUrl --isActive --discountPercent --minimumOrderValue --openHoursId --categoryId --subcategoryId --rank]
inboxos product-vendors update <id>                    # Partial (PATCH)
inboxos product-vendors delete <id>                    # Products are kept, without a vendor
```

---

### `products`

```bash
inboxos products list                                 # [--page --perPage]
inboxos products get <id>
inboxos products sendable --channel <channel>          # Products a `sendProducts` flow step can show [--keyword --page --perPage]; ready=false + reason when unsupported/no catalog
inboxos products create --name <name>
inboxos products update <id>                           # Full replace
inboxos products active update <id> --isActive <isActive>  # Show/hide without replacing
inboxos products delete <id>
inboxos products bulk-delete --ids <ids>
inboxos products import-template                       # XLSX template as base64 [--language]
inboxos products imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
inboxos products imports-files-headers <fileId>        # Column headers + suggestedColumnMap
inboxos products imports create --fileId <id>          # [--columnMap <json> --format <csv|xlsx>] columns recognised by name when omitted; 409 while one runs
inboxos products imports list                          # [--page --perPage --status --keyword --sort]
inboxos products find-by-imports <id>                  # Get one product import job
inboxos products meta-catalog delete                   # Disconnect Meta Catalog; 409 while a sync runs
inboxos products meta-catalog-items                    # [--keyword] Search catalog items (max 20, ordered by name; use --keyword); returns each `retailerId` (e.g. a `sendViewCatalog` step's `thumbnailProductId`); `connected` false when none
```

---

### `qr-codes`

```bash
inboxos qr-codes list
inboxos qr-codes get <id>
inboxos qr-codes create --name <name>
inboxos qr-codes update <id>
inboxos qr-codes delete <id>
```

---

### `questionnaires`

```bash
inboxos questionnaires list
inboxos questionnaires get <id>
inboxos questionnaires create --name <name>
inboxos questionnaires update <id>                     # Full replace
inboxos questionnaires delete <id>
inboxos questionnaires rename update <id> --name <name>
inboxos questionnaires duplicate add <id>
inboxos questionnaires submissions list <id>           # [--page --perPage]
inboxos questionnaires submission get <id> <submissionId>
inboxos questionnaires submission delete <id> <submissionId>
inboxos questionnaires stats list <id>                 # Submission/completion stats
```

---

### `ref-links`

```bash
inboxos ref-links list                              # [--keyword --sort]
inboxos ref-links get <id>
inboxos ref-links create --name <name>
inboxos ref-links update <id>
inboxos ref-links delete <id>
inboxos ref-links chat-widget list <id>             # Chat widget settings + embedCode (<script> tag)
inboxos ref-links chat-widget update <id>           # Replace all widget settings (--authorizedDomains --hiddenInboxIds --logoFileId --logoBackgroundColor --brandName --brandUrl)
```

---

### `smtp-integrations`

```bash
inboxos smtp-integrations list
inboxos smtp-integrations get <id>
inboxos smtp-integrations create --username <username> --password <password> --fromAddress <fromAddress>
                                                        # [--provider]
inboxos smtp-integrations update <id>
inboxos smtp-integrations delete <id>
```

---

### `spreadsheets`

```bash
inboxos spreadsheets list
inboxos spreadsheets get <id>
inboxos spreadsheets create --url <url>               # Connect a Google Sheets spreadsheet
inboxos spreadsheets update <id>
inboxos spreadsheets delete <id>
inboxos spreadsheets worksheets list <id>
inboxos spreadsheets headers list <id> <worksheetName>
```

---

### `threads-comments`

```bash
inboxos threads-comments list
inboxos threads-comments get <id>
inboxos threads-comments create
inboxos threads-comments update <id>
inboxos threads-comments delete <id>
inboxos threads-comments bulk-delete --ids <ids>
inboxos threads-comments threads-posts                # List eligible Threads posts [--inboxId]
```

---

### `tiktok-channels`

```bash
inboxos tiktok-channels list|get <id>
inboxos tiktok-channels comment-to-message list <id>  # Live state from TikTok
inboxos tiktok-channels comment-to-message update <id> --enabled <enabled>
```

---

### `tiktok-comments`

```bash
inboxos tiktok-comments list
inboxos tiktok-comments get <id>
inboxos tiktok-comments create
inboxos tiktok-comments update <id>
inboxos tiktok-comments delete <id>
inboxos tiktok-comments bulk-delete --ids <ids>
```

---

### `token`

```bash
inboxos token list                                    # Calling token's workspaceId, permission, and scopes
```

---

### `user-persistent-menus`

```bash
inboxos user-persistent-menus list
inboxos user-persistent-menus get <id>
inboxos user-persistent-menus create --name <name> --persistentMenus <persistentMenus>
inboxos user-persistent-menus update <id>
inboxos user-persistent-menus delete <id>
```

---

### `webchats`

```bash
inboxos webchats list
inboxos webchats get <id>
inboxos webchats create --name <name>
inboxos webchats update <id>
inboxos webchats delete <id>
```

---

### `zalo-channels`

```bash
inboxos zalo-channels list|get <id>
inboxos zalo-channels tag-sync update <id> --enabled <enabled>
```

---

### `zalo-personal-channels`

```bash
inboxos zalo-personal-channels list|get <id>
inboxos zalo-personal-channels create --name <name> --imei <imei> --cookie <json> --userAgent <ua>
inboxos zalo-personal-channels update <id>
inboxos zalo-personal-channels delete <id>
inboxos zalo-personal-channels sync add <id>
inboxos zalo-personal-channels groups list <id>
inboxos zalo-personal-channels members list <id> <groupId>
inboxos zalo-personal-channels members refresh <id> <groupId>
```

---

### `line-channels`

```bash
inboxos line-channels list|get <id>
inboxos line-channels create --channelId <id> --channelSecret <secret>
inboxos line-channels delete <id>
inboxos line-channels test-webhook add <id>   # POST /v1/line-channels/{id}/test-webhook; no collision, derived name ends in `:add`
```

---

## Known command-name collisions

Commands are named by `pathAndMethodToCommandName` (`apps/cli/src/openapi-loader.ts`) from `{path, method}` alone, ignoring the router's own action key. When two operations under the same resource reduce to the same name, `toolsToCommands` keeps the first and silently drops the second (a `Warning: duplicate command name "..." — skipping` line on stderr). Every entry below was verified against source, not just the stderr warning.

| Command name | Colliding operations | What's reachable |
|---|---|---|
| `media-library:folders` | `POST` (create) vs `GET` (list) `/v1/media-library/folders` | Only `list` |
| `media-library:find-by-folders` | `PUT` (rename) vs `DELETE` (delete+contents) `/v1/media-library/folders/{folderId}` | Only one |
| `media-library:files` | `POST` (register) vs `GET` (list) `/v1/media-library/files` | Only `list` |
| `media-library:find-by-files` | `GET` vs `DELETE` `/v1/media-library/files/{fileId}` | Only `get` |
| `minigames:update` | `PUT` (full) vs `PATCH` (partial) `/v1/minigames/{id}` | Only one |
| `integrations:find-by-ai` | `GET`/`PUT`/`DELETE /v1/integrations/ai/{provider}` (get/connect/disconnect) | Only `GET` — connecting or disconnecting an AI provider has no CLI command |

Resolved by explicit names in `COMMAND_NAME_OVERRIDES` (`apps/cli/src/openapi-loader.ts`): `integrations update-ai` (`PATCH /v1/integrations/ai/{provider}`, the AI Reply switch — without the override it would collide with `find-by-ai`), `bot-fields set`, `bot-fields edit`, `contacts set-custom-field`, `contacts clear-all-custom-fields` (the old `contacts custom-field delete <identifier>` cleared **every** field; it now clears one and needs `<idOrName>`), `ads create-campaign`, `ads create-conversion-rule` / `update-conversion-rule` / `delete-conversion-rule`, `analytics reset-flow-stats`.

Root cause for the remaining `integrations:find-by-ai` row: `pathAndMethodToCommandName`'s remainder branch derives `${group}:${subResource}:update` (or its GET/DELETE equivalents) without folding the HTTP method into the name when a literal second path segment is followed by a param — unlike the sibling GET/DELETE branches, which already do this for the two-segment case.

All of these operations remain reachable over HTTP directly; only the CLI's generated command for the losing operation is missing.

## Caching

The CLI caches the API spec at `~/.inboxos/openapi-cache.json` for 1 hour to avoid fetching on every run.

```bash
# Force refresh the spec cache
inboxos --refresh-spec <command>

# Or delete the cache manually
rm ~/.inboxos/openapi-cache.json
```

Cache TTL can be overridden via environment variable:

```bash
INBOXOS_SPEC_CACHE_TTL_SECONDS=300 inboxos tags list
```

---

## Getting Help

```bash
inboxos --help                          # List all command groups
inboxos contacts --help                 # List actions for a group
inboxos contacts message --help         # List subactions
inboxos contacts message send --help    # Show options for a specific action
```

---

## Releasing (maintainers)

`@hvantoan/inboxos` on npm is published automatically by `.github/workflows/publish-cli.yml` on a `v*` release tag: tag `v1.9.0` publishes `@hvantoan/inboxos@1.9.0`. A tag with a prerelease suffix (`v2.0.0-rc.1`) publishes under the `next` dist-tag instead of `latest`.

Nobody tags a release by hand: `.github/workflows/auto-release.yml` resolves the next version from the commits merged to `main`, writes it into `apps/cli/package.json` (and every other manifest) in a `chore(release): vX.Y.Z` commit, pushes the tag, and dispatches the publish workflow. The publish workflow still stamps the tag's version before building, so re-running an older tag publishes that tag's version. Do not publish by hand; the npm package and the repository therefore always name the same version. See [docs/deploy/release-flow.md](../../docs/deploy/release-flow.md).
