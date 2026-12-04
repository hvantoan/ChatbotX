# Zalo Personal channel

A Zalo Personal channel connects one personal Zalo account to InboxOS through
the gateway (`integrations/zalo-personal`). Contacts for the account's friends
and groups are created by **Sync** (`POST /v1/zalo-personal-channels/{id}/sync`
and the Sync button in the channel card).

## What Sync does

1. Lists every friend (`listFriends`) and every group (`listGroups`) from the
   gateway, which reads the current name and avatar from Zalo.
2. Imports them as contacts on the channel's inbox. Friends resolve to the
   friend's Zalo user id; groups resolve to `group:<groupId>`, the same id an
   inbound group message uses, so a repeated Sync never duplicates a contact.
3. Starts the background group message history backfill on the gateway.

**Existing contacts are refreshed.** The import sets the contact's `firstName`
and `avatar` to what Zalo reports right now, for groups and 1-1 friends alike.
This is how a group whose contact was created before the gateway could look up
group info (and was therefore named after its thread id) gets its real name on
the next Sync.

- The Zalo display name **wins over a name edited by hand in InboxOS**. A Sync
  is an explicit user action, so it is the authority for these two fields.
- Only `firstName` and `avatar` are written. Phone, email, notes, tags,
  custom fields and everything else stay untouched.
- A group or friend that Zalo reports without an avatar keeps the avatar
  already stored; Sync never clears it.
- A field that already matches is not written, so a second Sync over unchanged
  data is a no-op.

The response reports, per list, `total`, `imported` (new contacts) and
`updated` (existing contacts whose name or avatar changed). The Sync toast
shows the combined friend + group `updated` count.

## Scope

The refresh is opt-in per import call (`refreshExisting: { firstName, avatar }`
on `bulkImportChannelContacts`). Every other channel's import — Messenger,
TikTok, Instagram coexist, contact scan — keeps its insert-only behavior.

The inbound message path is unchanged: when a live group message carries no
thread name, the integration still falls back to the thread id (see
`integrations/zalo-personal/src/handlers/message/incoming-message.ts`). The next
Sync repairs such a contact.

## No schema change

Refresh is an in-place update of existing `Contact` rows; there is no migration
and no name history. Cache entries tagged `contacts:{workspaceId}` /
`contacts:{contactId}` are invalidated after the import transaction commits.
