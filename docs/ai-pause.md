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

## Worker behavior

The running worker obeys the resolved state on the inbound path
(`apps/worker/src/integration/handlers/automated-response/index.ts`, gate + draft in
`.../automated-response/ai-pause.ts`).

**Both AI call sites are gated.** The legacy default agent (`aiAgentService.findDefault` →
`runAgentReply`) and the Global Router dispatch (`globalRouterService` → destination agent) read
one decision per inbound job, taken after Keywords, Search Products and the automated-response
chain and before either of them. While `paused` is true and `botEnabled` is true:

- nothing reaches a model, and no AI message is sent;
- one draft is composed for the customer turn (`reason = ai_paused`);
- the Workspace's default reply flow still fires for the turn the AI did not answer, exactly as
  it does when the agent fails (`bot_response_default_reply_flow_ai_paused`, fallback event
  `bot_response_fallback_ai_paused`).

Keyword replies, automated-response flows, product replies, trigger actions, webhooks and
analytics are untouched: they run *before* the gate, and a turn they handled produces no draft.
Because the Global Router is itself a model call, a paused conversation is never routed by it —
its Flow/handoff destinations do not fire either while the pause holds.

**When a draft is produced.** Only for a customer (`contact`) turn that carries text or an
attachment, and only when the workspace has a resolvable default AI agent, the kill switch is off
and the owner's bot-message quota is not exhausted; those three cases log a reason and call no
model. The suggestion reuses the reply path's context (same AI context, history, summary and
file-only prompt) and the agent's resolved model list, but runs through `generateAIReplyText`, which
disables tools — a draft can never call `sendMessage`, a flow, a handoff or an MCP tool. One row per
turn: a redelivered job finds the existing row (any status) and composes nothing, so a retry costs
no second model call. When a newer customer turn gets its suggestion, the conversation's older
`pending` drafts are marked `skipped` with `new_customer_message`, so only the latest turn stays
pending (a failed composition never drops the older suggestion). The supersede check and write
commit in one per-conversation locked transaction ordered by the customer trigger turn, so a late
completion for an older turn cannot retire a newer turn's pending draft.

**`bot_off`.** A conversation with `botEnabled = false` keeps today's behavior — the whole chain
(Flows, keywords, default reply, AI) stays stopped — but the turn still gets a draft with
`reason = bot_off` (PO decision 2026-12-08, option A). The handoff re-entry job forwards the turn
even when it does not re-enable the bot; the forwarded job enters the draft-only `bot_off` branch
rather than the automation chain. The kill switch still suppresses it.

**A staff reply pauses the AI.** Both staff paths write `staff_reply` +
`aiPausedUntil = now + staffReplyAutoPauseMinutes` (`0` minutes → `indefinite`), each message
pushing the instant forward again, and skip the turn's unrelated pending drafts with
`staff_replied`. The guarded write never replaces an indefinite pause and never shortens a later
active timed pause. When the send explicitly attributes a pending draft (`aiDraftResolution` with
`used` or `edited`), that draft is first resolved with the actual sent message id, so the
staff-reply skip only retires the other pending drafts. Because a message row can live on a
different shard from the draft table, attribution cannot always share one transaction: the send
validates the draft before storage work, re-checks it after slow attachment work and deletes only
the new upload/copy objects if that second check rejects. If supersession still wins after the row
is created it aborts before queueing and marks that row as a failed send instead of leaving an
apparently successful unsent message.

- a message sent from the inbox, recorded once in `recordAgentReply` (so both the text and the
  inbox "send flow" branches are covered);
- a channel echo of a reply sent from the channel's own UI, decided by origin — an echo of one of
  our own sends (bot/AI or an inbox send already recorded), a third-party/Business-AI echo, and an
  imported historical outgoing message never count (`shouldPauseAiForStaffEcho` in
  `apps/worker/src/integration/handlers/staff-echo.ts`).

The write is best effort (a failure is logged, the send still succeeds), never touches
`botEnabled`/`botResumeAt`, never sets `awaitingHumanReplySince`, never emits
`conversation:transferred_to_human`, and is skipped when `staffReplyAutoPauseEnabled` is false.

**Auto-resume.** The `resumeExpiredAiPauses` schedule job (`apps/worker/src/schedule/handlers/`)
runs **every minute at :12** and calls `aiPauseService.settleExpiredPauses`. It pages
`conversationAiPauseRepository.listDueResumes` oldest-instant-first, reading
`AI_PAUSE_RESUME_BATCH_SIZE` (200) rows per page for at most `AI_PAUSE_RESUME_MAX_BATCHES` (5)
pages per run (1000 rows), and settles each row with a guarded update scoped by its own
`workspaceId` (mode is still `timed`/`staff_reply` **and** the instant is still `<= now`).

- Idempotent: a settled row no longer matches, so a second run is a no-op, and a pause a staff
  message pushed forward between the read and the write is never shortened.
- `indefinite` and `running_override` are never resumed by the job — only a human lifts those.
- No message is sent; past the batch cap the remaining backlog drains on the next runs.
- Logs one line only when `settled > 0`; a run holding the distributed lock skips with a warning.

After settlement the conversation has no state of its own, so `aiPauseService.resolve` returns
`paused: false` (or the channel/workspace default) and the inbox badge flips without waiting for
the next inbound message.

**Draft lifecycle on the turn boundary.** `pending` drafts become `skipped` with `staff_replied`
(staff replied), `new_customer_message` (a newer customer turn took over), `conversation_closed`
(the conversation was archived) or `ai_resumed` (the API resume path). A terminal draft is never
re-marked or resurrected.

## Out of scope (for CB-70)

UI components (CB-71/72), learning a staff style from drafts, per-contact pauses, draft
statistics, push notifications, and overnight (cross-midnight) schedules.

## Known trade-offs

The draft runs with tools disabled, so a suggestion cannot use a knowledge-base, product or MCP
tool the way a sent reply would; it is grounded on the agent prompt, the conversation history and
any context already in the prompt. A pause also stops the Global Router from evaluating the turn,
because that evaluation is itself a model call — its Flow/handoff destinations therefore do not
fire while the pause holds.
