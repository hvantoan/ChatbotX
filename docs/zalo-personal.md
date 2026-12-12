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

## Inbound delivery guarantees

The gateway forwards every Zalo event to the builder as a webhook with the same
JSON body for every attempt, so the builder's dedupe by `sourceId` (the Zalo
`messageId`) is what makes delivery at-least-once instead of duplicating.

- **Transient failures are retried.** A network error, `429` or any `5xx`
  retries the identical body up to five times, waiting roughly 2s, 5s, 15s,
  30s and 60s (with jitter). This covers a builder restart or an unrouted
  proxy: the 2026-12-12 incident lost ~150 history deliveries to a `503` burst
  because a single failure was only logged.
- **A rejected body is not retried.** Any other `4xx` means the builder will
  reject the same payload again, so it is logged and dropped immediately.
- **A still-unreachable builder does not lose messages.** Deliveries that
exhaust the ladder are held in memory, oldest first (2000 per account; the
oldest is dropped and the count logged past that), and the queue is replayed
in order after the next successful delivery. While the queue is non-empty the
builder is known to be down, so each further delivery gets a single attempt and
then queues: a 150-message history batch costs one ladder, not 150.
- **Replay is at-least-once, not in order.** A newer live message reaches the
builder before the older queued ones, so the store may receive them out of
order; each carries its original `timestamp` (stored as `occurredAt`), which is
what the conversation is ordered by.
- **History is requested again when a delivery was lost.** A history batch that
exhausted its retries clears the `initialSyncDone` flag, so the next
`connected` event asks Zalo for `old_messages` again instead of assuming the
history already landed, and a drain that catches up re-requests it immediately
(the session usually stays connected: it was the builder that was down). The
queue is dropped when the account stops, because it belongs to the integration
session that is going away.
- **History forwarding is sequential.** `old_messages` batches and the manual
group backfill deliver one message at a time, each with its own retry ladder, so
a recovering builder never receives a parallel burst.

## Group names on live messages

A live group message carries no thread name, so the contact is named
`Group <threadId>` unless the name is known. The gateway therefore resolves the
group's name and avatar with `getGroupInfo` and sends them as `threadName` /
`threadAvatar`, cached per account for 10 minutes so ordinary traffic costs no
extra Zalo call. A failed lookup is not cached and degrades to the payload as
received, so the next message retries it; Sync still repairs any contact
created before the lookup succeeded.

## Scope

The refresh is opt-in per import call (`refreshExisting: { firstName, avatar }`
on `bulkImportChannelContacts`). Every other channel's import — Messenger,
TikTok, Instagram coexist, contact scan — keeps its insert-only behavior.

A group contact still falls back to the thread id when the live lookup fails
(see `integrations/zalo-personal/src/handlers/message/incoming-message.ts`). The
next Sync, or the next live message after the lookup succeeds, repairs it.

## No schema change

Refresh is an in-place update of existing `Contact` rows; there is no migration
and no name history. Cache entries tagged `contacts:{workspaceId}` /
`contacts:{contactId}` are invalidated after the import transaction commits.
