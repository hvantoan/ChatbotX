# Auto-reply to unanswered messages (CB-76)

A workspace-level switch that catches customer messages the live inbound path
failed to answer — a lost job, a worker restart, a provider failure before the
CB-77/78 retry and fallback fixes, or a message that arrived while the AI was
paused and is still inside the lookback window.

It never sends anything by itself. It re-queues the **existing**
automated-response job for a message, so every gate the live path applies
(bot switch, AI pause, keyword/AI dispatch, retry, fallback handoff) still
applies when the job runs.

## Settings

| Field | Column | Default | Range |
| --- | --- | --- | --- |
| Sweep switch | `Workspace.autoReplyUnrepliedEnabled` | `false` | boolean |
| Lookback window | `Workspace.autoReplyUnrepliedWindowHours` | `24` | 1–168 hours |

Both are edited from **Settings → AI Agents** (the "Auto-reply to unanswered
messages" card button, next to the bot reply delay), and through the public API
`workspaceSettings.get` / `workspaceSettings.update` with
`autoReplyUnrepliedEnabled` and `autoReplyUnrepliedWindowHours`. The range is
validated in `workspaceService.updateSettings`, so the builder action and the
API share one rule. The switch applies to **every channel and every AI agent**
of the workspace; there is no per-channel or per-agent variant.

With the switch off the system behaves exactly as before: the scheduled job
finds no enabled workspace and returns before reading a single conversation.

## The sweep

Cron `*/5 * * * *` (`sweepAutoReplyUnreplied` in the schedule worker),
serialized by `distributedLock` under `schedule:sweep-auto-reply-unreplied`
with a module-level re-entrancy flag, mirroring `resumeExpiredAiPauses`.

Per enabled workspace, in pages of 50 candidates and at most 500 candidates
examined, newest first:

1. A candidate is a `Message` that is its conversation's own latest
   non-activity, non-deleted message, older than **2 minutes** (never race the
   live path) and newer than `now - windowHours`.
2. The conversation must be unarchived, and the message must be
   `messageType = 'incoming'` with `senderType = 'contact'`. Because "latest"
   is decided in the same query, an outgoing `bot`/`user`/`api` message after
   the customer message excludes the conversation by construction.
3. Skipped and counted, without consuming the per-scan cap: a media-only
   message (`skippedNoText` — mirrors `enqueueMessage`, which only queues one
   when an inbound keyword rule matches), `botEnabled = false`
   (`skippedBotOff`), and `aiPauseService` reporting paused (`skippedPaused`).
4. A Redis `SET NX` marker `auto-reply-unreplied:<workspaceId>:<messageId>`
   with a TTL of `max(windowHours, 24h) + 1h` is written **before** the
   enqueue; a marker hit is `skippedDuplicate`. A failed enqueue logs, keeps
   the marker and stops there: one attempt per message per marker TTL, the live
   path and the operator own retries.
5. At most **50** conversations are enqueued per workspace per scan.

The enqueue is `enqueueAutomatedResponseJob` from
`@inboxos.io/automated-response` — the same helper the live inbound path uses,
so the job id (`automated-response-<messageId>`), the BullMQ deduplication key
(`automated-response:<conversationId>-<contactInboxId>:messages`) and the
per-conversation SimpleQueue entry that `processPendingMessages` reads are
identical in both paths.

One structured log line per scan that scanned something:
`{ workspaces, scanned, skippedBotOff, skippedPaused, skippedDuplicate, skippedNoText, enqueued }`.
No message content and no customer identifiers beyond the ids the worker
already logs.

## Query shape

Index-friendly by design, with no new index:

- driving scan: `Message_workspace_created_idx` (`workspaceId`, `createdAt`
  DESC), with `ORDER BY "createdAt" DESC, "id" DESC` matching the index and a
  `(createdAt, id)` keyset for paging;
- the "is this the conversation's latest" probe per row rides
  `Message_conversation_history_idx` (`conversationId`, `createdAt` DESC,
  `id` DESC);
- the join reads `Conversation` by primary key (`botEnabled`, `archivedAt`).

The workspace list itself is a filtered scan of `Workspace` on the new boolean
column (small table, no index needed).

## Gating table

| State at scan time | Result |
| --- | --- |
| Switch off (workspace) | no query at all |
| Conversation archived | not a candidate (query) |
| Latest non-activity message is outgoing/activity | not a candidate (query) |
| Message younger than 2 minutes | not a candidate (query) |
| Message older than the lookback window | not a candidate (query) |
| Media-only message (no text, no `refLink`) | `skippedNoText` |
| `botEnabled = false` | `skippedBotOff` |
| AI pause resolver says paused | `skippedPaused` |
| Marker already written for this message | `skippedDuplicate` |
| Enqueue throws | logged, marker kept, scan continues |
| Otherwise | enqueued (max 50 per workspace per scan) |

## Out of scope

Per-channel or per-agent switches, statistics or notifications, answering
media-only messages, back-filling conversations older than the window, archived
conversations, and any new send path or queue.
