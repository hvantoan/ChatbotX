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

## Group snapshots and members

Sync also stores every group in `ZaloPersonalGroup` (name, avatar, membership
status, snapshot metadata) and enqueues a background `low`-queue job
(`zaloPersonalMemberBackfill`) that snapshots active groups whose roster is
missing or stale (older than 24 hours, `syncedAt IS NULL` or past the
freshness window) from the gateway. Sync returns
immediately with `memberBackfillQueued`; the job runs under the gateway's
per-account member-call budget and stores members in
`ZaloPersonalGroupMember`. Each completed group gets `syncedAt`, so a run that
hits the call budget or a transient gateway error requeues itself with a delay
(from the gateway's `retryAfterSeconds`/backoff, capped at 5 minutes) and
resumes at the unfinished group without redoing completed ones.

The gateway snapshots a group through
`GET /accounts/:zaloUid/groups/:groupId/members` (optional `refresh=true`,
`priority=interactive|background`). It unions `memberIds`, `memVerList` and
inline `currentMems`, reads profiles in batches of 20, fails the whole snapshot
if any batch fails, resolves `owner`/`admin`/`member` roles, sorts
owner -> admin -> member then display name (`vi`, case-insensitive), and reports
`totalMember`, `returnedCount` and `isTruncated`. Work is serial per account;
`ZALO_PERSONAL_MEMBER_CALLS_PER_MINUTE` (default 60) bounds real Zalo calls
(`getGroupInfo` = 1, each 20-member `getGroupMembersInfo` chunk = 1). Manual
refresh has a 60-second per-group cooldown and upstream 429/5xx puts
non-interactive work into backoff.

The public API separates stored reads from snapshot writes:

- `GET /v1/zalo-personal-channels/{id}/groups` lists the channel's stored groups
  for the allowlist picker.
- `GET /v1/zalo-personal-channels/{id}/groups/{groupId}/members` is strictly
  read-only: it returns the stored snapshot (`group`, `members`, `syncedAt`,
  `isStale`, `membershipStatus`, optional `staleReason` / `refreshCooldownUntil`)
  without calling the gateway or writing. A group synced by Sync but not yet
  snapshotted returns its metadata with `syncedAt=null` and `members=[]`; an
  unknown/unstored group returns 404. A read-only token can call this route.
- `POST /v1/zalo-personal-channels/{id}/groups/{groupId}/members/refresh`
  fetches a fresh snapshot from Zalo and stores it, honoring the per-group
  cooldown and account rate limit. It is a mutation, so workspace tokens need
  write permission (read-only tokens are rejected) and trial-expired
  workspaces are blocked. When the session is disconnected, rate-limited or
  upstream fails and a snapshot exists, the stored data is returned with
  `staleReason` (`session_disconnected`, `rate_limited` or `upstream_error`).
  With no stored snapshot and a disconnected session the response is 409;
  other upstream failures are 503 and a cooldown/rate-limit is 429. A gateway
  404 marks a known group `membershipStatus=not_found`.

Snapshot writes use `snapshotStartedAt` as a freshness guard: a snapshot whose
`snapshotStartedAt` is older than the stored one aborts before touching any
members, and upserts/deletes never overwrite rows touched by a newer event
(`lastEventAt` newer than the snapshot start). Absence-based deletion runs only
for complete snapshots: when `isTruncated` is true the returned members are
upserted but stored members omitted from the partial response are kept. The
member panel ("Members (N)") in the contact sidebar reads the stored roster only
for Zalo Personal group conversations (`sourceId` starts with `group:`),
enforces the caller's conversation chat scope, remains readable after trial
expiry, and offers name/zalo/UID search, refresh with cooldown countdown, and
banners for stale/offline, partial truncation and left/not-found membership.
The settings dialog replaces the raw allowlist input with a searchable
multi-select of active synced groups (raw group ids are stored; unknown, left or
not_found ids are not offered as normal options and remain as warning chips).

Group messages keep the stored `text` format `[senderName] raw text` for
automation/AI/preview compatibility, and additionally carry structured
`contentAttributes.zaloGroup`:

```json
{
  "zaloGroup": {
    "sender": { "uid": "...", "name": "...", "avatar": "...", "isSelf": false, "kind": "member" },
    "mentions": [{ "uid": "...", "pos": 6, "len": 5, "isAll": false, "isMe": true }]
  }
}
```

`kind` is `system` for empty/`"0"` sender ids, `self` for self messages and
`member` otherwise. Mention `pos`/`len` are UTF-16 offsets into the stored
`text` (the `[senderName] ` prefix length is added). The gateway and
integration both drop invalid mentions individually (non-safe-integer,
negative/fractional, zero/negative length, or out of bounds) so one malformed
mention never rejects a group message; 1-1 message payloads are unchanged. The inbox UI shows the sender name
and avatar (initials fallback), hides the duplicated stored prefix visually and
highlights mention spans; legacy messages without metadata render as before.

`group_event` listener/webhook/worker reconcile is intentionally left for the
follow-up task (B2).

## Group events (membership, name, avatar)

The gateway registers `api.listener.on("group_event", ...)` when a session
connects and again after every reconnect (a reconnect logs in again, so the new
listener gets its own registration). Each event is normalized to a compact
payload and delivered over the same signed webhook as messages, in a
backward-compatible envelope: `eventType: "group_event"`. A message payload is
unchanged and may omit `eventType` (or send `"message"`).

Deploy order: the builder and worker must accept the envelope **before** the
gateway that emits it. An older builder rejects the payload on `zod` parse and
answers 400, which the gateway drops after one attempt (no retry storm); group
events are lost during that window, and the next reconcile repairs them.

Applied events (idempotent, ordered by `lastEventAt`):

| zca-js `type` | Effect |
| --- | --- |
| `join` | upsert members from `updateMembers` (role `member` for new rows, existing role preserved); a member without a name is stored as its uid placeholder and the group is flagged `needsReconcile` |
| `leave` / `remove_member` / `block_member` | hard-delete the listed members, drop them from `adminIds`, decrement `totalMember`; if the removed uid is the connected account the group becomes `membershipStatus=left` and is never auto-reconciled again (chat history and the group contact are untouched); a later `join` that re-adds the account reactivates the group and flags it for reconcile |
| `add_admin` / `remove_admin` | maintain `adminIds` and the member role (`owner` for `creatorId`, never demoted) |
| `update` | group `name` (non-empty only), `creatorId`, and the group contact's `firstName` |
| `update_avatar` | group avatar (`fullAvt` then `avt`) and the group contact's `avatar`; an empty value never clears a stored one |
| `join_request` | ignored — no member is added and nothing is auto-approved |
| everything else (`update_setting`, topics, boards, links, unknowns) | logged and ignored |

The group contact is the `ContactInbox` with `sourceId = group:<groupId>` in the
same inbox; its caches (`contacts`, `contacts:{workspaceId}`,
`contacts:{contactId}`) are invalidated after the write commits.

Group events never run the group reply filter or any automation: membership data
stays accurate when auto-reply is disabled, and an event can never produce a bot
reply. Group events whose group was never stored by Sync are ignored (no row is
created from a webhook).

Ordering and races:

- Reading the group, its roster and the resulting plan happens **inside one
  transaction that locks the group row**, so an overlapping join and removal see
  each other's committed roster instead of each planning from the same stale
  read.
- Events are ordered by two separate watermarks. `lastEventAt` tracks the last
  **roster** event (join/leave/remove/block/admins/creator change); a rename or
  avatar change never advances it, so a delayed departure is not made stale by
  a newer rename. `metadataEventAt` tracks the last accepted **metadata** event
  (rename/avatar) used for the group contact: an older rename never overwrites a
  newer one, and a superseded rename still reaches the contact when no newer
  rename was applied (snapshots write the group and member tables only, not the
  contact).
- A roster event older than `lastEventAt` is discarded, as is a join/admin
  event older than the stored `snapshotStartedAt` (a snapshot completed after
  it). For a departure older than a snapshot, the snapshot is authoritative only
  for the rows it actually returned: rows it confirmed are kept, while
  carried-forward rows (omitted by a truncated snapshot) are still removed if
  the departure is newer than the row's last confirmation and never newer than
  `lastEventAt`. That removal is local roster cleanup of stale rows the
  refreshed provider total already excludes, so it does not decrement
  `totalMember` and never applies an ownership change (`creatorId` and roles
  stay with the newer snapshot); real departures still adjust the total and
  ownership.
- A rename/avatar event carrying an owner change applies that change only when
  the event is newer than `lastEventAt` and not superseded by the snapshot (it
  then advances `lastEventAt` to its own time). A stale owner change is dropped
  — the owner and roles are left untouched, `lastEventAt` is never regressed,
  and the group is flagged `needsReconcile` so a snapshot repairs ownership —
  while the group name/avatar and contact still follow the metadata watermark.
- Discarded roster deltas (and a departure of someone the stored roster does
  not list) set `needsReconcile` on the group — the flag is persisted even
  though the event itself is not applied, so the enqueued reconcile selects the
  group and repairs it.
- A truncated snapshot does not clear a pending `needsReconcile` (it did not
  verify the full roster); only a complete snapshot does.
- Departures prune `adminIds` and clear `creatorId` from the event's own uid
  list, so a partial roster that omits the row still drops the admin/owner.
- A 404 lookup (manual refresh or background reconcile) only marks the group
  `not_found` while `lastEventAt`, `metadataEventAt` and `snapshotStartedAt`
  are not newer than the moment the lookup started — a slow 404 cannot undo a
  rejoin. (The snapshot write guard applies the same three watermarks.)

## Reconcile

Events can be missed (gateway restart, builder downtime, a group that was never
snapshotted). Reconcile re-runs the member snapshot at low priority, so it never
queues ahead of a customer reply and never blocks a panel read:

- **Gateway reconnect.** When a session reconnects, the gateway sends a
  synthetic `group_event` with `type: "reconnect"` over the same webhook. The
  worker enqueues a `low` job that re-snapshots every active group of that
  account. A gateway process restart has no such signal; the sweep covers it.
- **`needsReconcile`.** A group flagged by an event (missing profile, creator
  left without a replacement) is re-snapshotted once, then the flag clears.
- **Sweep.** A schedule job every 6 hours enqueues the same `low` job for every
  Zalo Personal account, which picks groups that are stale (`syncedAt` older
  than 24 hours or never synced).

Reconcile never runs for `membershipStatus = left | not_found` (only a `join`
event that re-adds the account brings such a group back to `active`). It shares the
gateway's per-account serial call budget (`ZALO_PERSONAL_MEMBER_CALLS_PER_MINUTE`,
default 60) with the Sync backfill; priority order is interactive refresh >
Sync/event work > reconcile. A 429/5xx pauses the non-interactive work, keeps
the stored data (fail soft) and requeues with the gateway's retry delay, so a
sustained Zalo limit never becomes a call burst. Reconnect and sweep reconcile
the same active groups as a normal snapshot, so the write guards against a
concurrent event (below) apply unchanged.

Updates reach the panel on the next read: there is no realtime push, so the
stored snapshot is the source of truth and the stale/partial banners keep their
"eventually consistent" wording.

## Group message sender metadata

The gateway's normalized webhook payload carries raw group `mentions`
(`uid`, `pos`, `len`, optional `type`, preserving order) and optional
`senderAvatar`; both are optional and absent on 1-1 messages. The integration
converts mentions into the stored message offsets described above without any
extra Zalo call per message.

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
