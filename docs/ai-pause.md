# AI pause (is the AI allowed to reply right now?)

The AI agent and the classic bot can both be silenced for a conversation. `botEnabled` /
`botResumeAt` are the **bot** switch and keep their old meaning; this document describes the
**AI agent** switch, which is independent of them and lives on its own columns and table.

One resolver answers the question for every consumer — the worker's inbound path, the inbox
list, the public API/CLI/MCP — so an agent and the UI can never disagree:
`aiPauseService.resolve({ workspaceId, conversationId })` in
`packages/business/src/ai-pause/`.

## The answer

```ts
type AiPauseState = {
  paused: boolean
  reason: "kill_switch" | "schedule" | "conversation" | "channel_default" | "workspace_default" | null
  resumeAt: Date | null
  source: { level: AiPauseReason; id: string } | null
}
```

`reason` is `null` exactly when the AI may reply. `resumeAt` is `null` when only a write lifts the
pause (kill switch, `indefinite`, a `paused` default, or a schedule with no later window).
`source.id` names the row that decided: the workspace settings row (kill switch / workspace
default), the working-hours id (schedule), the conversation id, or the inbox id (channel
default).

## Priority

Highest first. The kill switch and the schedule **only ever pause** — they never force the AI to
run, and nothing below them can override them.

| # | Source | Pauses when | `resumeAt` |
| --- | --- | --- |
| 1 | `kill_switch` | the workspace switch is on | `null` (a human turns it off) |
| 2 | `schedule` | the configured working-hours schedule says so | end of the open window, or the next open instant |
| 3 | `conversation` | the conversation's own state says so | the stored instant (or `null` for `indefinite`) |
| 4 | `channel_default` | the channel's `defaultMode` is `paused` | `null` |
| 5 | `workspace_default` | the workspace's `defaultMode` is `paused` (and the channel has no row) | `null` |

`channel_default` and `workspace_default` are two levels of the same idea: the channel row's
`defaultMode` wins when it sets one, otherwise the workspace value applies and the answer says
`workspace_default` so an admin knows which screen to open.

## Conversation states (`Conversation.aiPauseMode`)

| Mode | Meaning |
| --- |
| `indefinite` | paused until a human resumes it; `aiPausedUntil` is `NULL` |
| `timed` | paused while `now < aiPausedUntil`; past it the conversation behaves as if it had no state, so **reading never needs a write to un-pause** |
| `staff_reply` | same as `timed`, and every new staff message pushes `aiPausedUntil` forward by `staffReplyAutoPauseMinutes` (clamped to `AI_PAUSE_MAX_MINUTES`, 30 days; `0` means "until a human resumes", stored as `indefinite`) |
| `running_override` | a human resumed the agent: it beats both defaults but **loses** to the kill switch and the schedule |

`running_override` is what `resume` writes, and it writes no `aiPausedUntil` — a resumed
conversation never carries a stale pause instant. Resuming also skips the conversation's pending
drafts with `ai_resumed`, because the AI answers that turn itself from now on.

Pausing or resuming never touches `botEnabled`/`botResumeAt`, never sets
`awaitingHumanReplySince`, and never emits `conversation:transferred_to_human`.

## Schedule

The schedule is a **working-hours** row (`workingHoursId`), evaluated in the workspace timezone
(`Workspace.timezone`, falling back to UTC) with the same duration helpers — and therefore the
same date-override and DST behaviour — as response-time metrics.

- `pause_during_hours` (the default): the AI is paused **inside** the open windows and lifts at the
  end of the window it is in. Outside them the schedule is not a pause source.
- `pause_outside_hours`: the mirror image. The AI is paused outside the windows and lifts at the
  next open instant; inside them the schedule is not a pause source and does not force the AI to
  run.

A channel row may override `workingHoursId` and `scheduleDirection` independently of the
workspace row. A deleted schedule (or a `workingHoursId` that does not belong to the workspace)
behaves as "no schedule" — never a cross-tenant lookup. Writes reject a foreign id with
not-found, and reject an **overnight shift** (`endMinute <= startMinute`): a window that crosses
midnight makes "inside open hours" and "the end of the current window" ambiguous, so it is out of
scope until someone specifies it.

The resolver looks at most `AI_PAUSE_SCHEDULE_SCAN_DAYS` (14) days ahead for the other side of a
window; a schedule that never opens again pauses with `resumeAt: null` instead of scanning
forever.

## Kill switch

Workspace-level only. Enabling stops **every** AI agent of the workspace, records the actor, the
instant and an optional reason, and writes an audit entry; disabling clears all three and writes
its own audit entry. Both directions are idempotent: changing a switch that is already in that
position writes nothing and audits nothing. The resolver reads the switch from the workspace row
(cached, 5-minute TTL, invalidated on write), so a flipped switch reaches the worker within
seconds.

## Settings and inheritance

`AIPauseSettings` holds one workspace row (`inboxId IS NULL`) and at most one row per channel.
Every setting column is nullable: on a channel row, `NULL` means "inherit from the workspace"; on
the workspace row it means "use `AI_PAUSE_DEFAULTS`" (`partials/ai-pause.ts`). A workspace that
never opened the settings has no row at all — the defaults are code constants, not database
defaults, because a drizzle `.default()` is invisible when no row exists.

| Column | Meaning |
| --- |
| `staffReplyAutoPauseEnabled` | pause the AI when a staff member replies |
| `staffReplyAutoPauseMinutes` | for how long (0 = until a human resumes) |
| `workingHoursId` | the schedule that drives the pause |
| `scheduleDirection` | `pause_during_hours` / `pause_outside_hours` |
| `defaultMode` | what a conversation without its own state does: `running` / `paused` |

Settings are cached per workspace (one small value for the workspace row, one for its channel
rows), tagged `ai-pause-settings:<workspaceId>` and invalidated on every write. Conversation state
is never cached: it is one row read behind the partial `Conversation_aiPausedUntil_idx`.

## Drafts (`AIDraft`)

While the AI is not allowed to answer, it can compose a suggestion instead of sending it: one row
per customer turn, unique on `(workspaceId, conversationId, triggerMessageId)` so a retried worker
upserts rather than duplicates. Drafts are never deleted by a normal flow (phase 2 learns a staff
style from them); only the conversation or workspace purge removes them.

Lifecycle: `pending` → `used` (sent as-is) | `edited` (sent after a human changed the text, both
carrying `sentMessageId`) | `skipped` (never sent, carrying `skipReason`: `staff_replied`,
`new_customer_message`, `dismissed`, `conversation_closed`, `ai_resumed`). A terminal draft can
never be re-marked or resurrected — the update only matches `status = 'pending'`, and a miss is
reported as not-found.

## API, CLI and MCP

Every operation is a public procedure first (invariant 23); the session API calls the same service
method with the caller's own permissions.

| Operation | HTTP | Scope | CLI |
| --- | --- | --- |
| `aiPause.getConversationState` | `GET /v1/conversations/{conversationId}/ai-pause` | `inbox` | `conversations ai-pause list` |
| `aiPause.setConversationPause` | `PUT /v1/conversations/{conversationId}/ai-pause` | `inbox` | `conversations ai-pause update` |
| `aiPause.resumeConversation` | `DELETE /v1/conversations/{conversationId}/ai-pause` | `inbox` | `conversations ai-pause delete` |
| `aiPause.listConversationStates` | `POST /v1/conversations/ai-pause/states` | `inbox` | `conversations ai-pause-states` |
| `aiPause.getChannelSettings` | `GET /v1/inboxes/{inboxId}/ai-pause` | `settings` | `inboxes ai-pause list` |
| `aiPause.setChannelSettings` | `PUT /v1/inboxes/{inboxId}/ai-pause` | `settings` | `inboxes ai-pause update` |
| `aiPause.clearChannelSettings` | `DELETE /v1/inboxes/{inboxId}/ai-pause` | `settings` | `inboxes ai-pause delete` |
| `aiPause.getWorkspaceSettings` | `GET /v1/ai-pause/workspace-settings` | `settings` | `ai-pause workspace-settings get` |
| `aiPause.setWorkspaceSettings` | `PUT /v1/ai-pause/workspace-settings` | `settings` | `ai-pause workspace-settings update` |
| `aiPause.getKillSwitch` | `GET /v1/ai-pause/kill-switch` | `settings` | `ai-pause kill-switch` |
| `aiPause.enableKillSwitch` | `POST /v1/ai-pause/kill-switch/enable` | `settings` | `ai-pause kill-switch-enable` |
| `aiPause.disableKillSwitch` | `POST /v1/ai-pause/kill-switch/disable` | `settings` | `ai-pause kill-switch-disable` |
| `aiPause.listDrafts` | `GET /v1/ai-drafts?conversationId=` | `inbox` | `ai-drafts list` |
| `aiPause.getLatestDraft` | `GET /v1/ai-drafts/latest?conversationId=` | `inbox` | `ai-drafts latest` |
| `aiPause.markDraft` | `PUT /v1/ai-drafts/{draftId}` | `inbox` | `ai-drafts update` |

The MCP tool names come from the operation ids (`ai_pause_get_conversation_state`, …); they are
reachable through `search_tools`/`call_tool` rather than the default tool list.

### Permissions

- Conversation pause/unpause and drafts: inbox access — the same rule the inbox and every
  conversation mutation uses, plus the member's conversation scope for an `onlyAssignedContacts`
  member.
- Channel settings, workspace settings and the kill switch: **owner or admin** (`superAdmin`). An
  agent gets `403`.
- Every read and write is filtered by `workspaceId`; an id from another workspace is `not-found`,
  never a permission error that would confirm it exists.
- The public API is workspace-level by construction: the workspace token (or MCP OAuth principal)
  names the workspace and its scope decides the area; a member credential can only reach the routes
  on the mobile allowlist.

## Audit

Audited through the shared audit service and actor context: the kill switch on/off (actor, reason)
and settings changes (field diff, including clearing a channel override back to inherited). A
refused or no-op write produces no entry.

## Out of scope (for CB-69)

Draft generation itself, the worker's AI call sites, the auto-resume job for expired `timed`
pauses, UI components, learning a staff style from drafts, per-contact pauses, push notifications,
and overnight (cross-midnight) schedules.
