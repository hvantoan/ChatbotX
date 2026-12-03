# Master Agent (workspace operator assistant)

An in-product assistant that operates the workspace **through the public API**:
contacts, flows, broadcasts, AI agents, inbox, pipelines — everything the
catalog exposes. It never bypasses the API: every write the agent proposes
goes through the same endpoints, the same permissions and the same validation
an operator with a workspace token would face.

## Architecture

```text
member / workspace-token caller
  → POST /v1/master-agent/messages  (or the builder chat)
  → masterAgentService.sendMessage  (packages/business/src/master-agent)
      stores user turn + pending assistant row in MasterAgentMessage
      enqueues processMasterAgent on the aiAgent queue
  → worker consumer (apps/worker/src/ai-agent/handlers/process-master-agent.ts)
      loads the session and the MasterAgentConfig
      runs ONE cheap classify call (apps/worker/src/lib/master-agent/router.ts):
        chat     → answer without the catalog (no tools)
        off_topic→ fixed reply, no model call at all
        operate  → the full turn (the default, and the fail-open route)
      mints a 5-minute internal credential for the turn
      runs generateText with the catalog meta-tools
  → meta-tools (apps/worker/src/lib/master-agent/run.ts)
      search_tools / inspect_tool / call_tool / get_guide
      call_tool validates args, then enforces hitlPolicy server-side
      before any HTTP call
  → HTTP to the workspace's own public API
```

### Configuration — not an AIAgent row

The Master Agent is **not** a record in `AIAgent`. Its configuration lives in
`MasterAgentConfig` (one row per workspace): `llmModels` (reply models) and
`classifyModels` (the router's models), both in the `AIAgentProviderModels`
shape and both picking from the workspace's connected AI integrations, an extra
`prompt` appended after the built-in system prompt, `enabled`, and
`autoApproveDiff`. Read/write via `masterAgent.getConfig` /
`masterAgent.updateConfig` — public procedures like everything else
(invariant 23).

**An empty list means "inherit the workspace default"** (see
[ai-providers.md](./ai-providers.md)). `getConfig` therefore returns both the
stored lists and the resolved ones (`effectiveLlmModels`,
`effectiveClassifyModels`), so the settings form can show which model actually
runs. `llmModels` maps onto the physical `models` column: the original
`*_master_agent` migration is not on `main` yet, and renaming a column the very
next migration still has to migrate buys nothing.

The UI lives at Settings → Master Agent
(`/space/{workspaceId}/settings/master-agent`); writing it requires the
`masterAgentManage` permission.

### Where the chat lives — a floating launcher, not a page

Every `/space/{workspaceId}/*` page (both layout trees, including the flow
editor's no-sidebar one) mounts a floating Master Agent button
(`features/master-agent/components/master-agent-launcher.tsx`). Clicking it
opens a panel at the same spot: the chat fills the body, the header carries a
history button (a `Sheet` with a keyword search over `masterAgent.listSessions`,
which the sheet re-keys so paging starts over per keyword), a full-screen
toggle, and a badge with pending approvals
(`masterAgent.countPendingActions`, polled every 30s while the panel is closed
and never from a background tab). The panel is a lazy `next/dynamic` chunk; only
the round button ships in the initial bundle.

The composer starts two lines tall, grows with the draft up to five lines and
scrolls beyond that. Enter sends and Shift+Enter inserts a newline on a
hardware keyboard; a touch keyboard keeps Enter for the newline (most have no
Shift), so it sends with the Send button or Ctrl/Cmd+Enter. The rules live in
`lib/keyboard/should-send-on-enter`, shared with the Inbox and webchat
composers, which also covers IME typing — a composing Enter, and Safari's
`keyCode === 229` after the composition has already ended, never send.

Known trade-off from that shared rule: the device is classified by its pointer
(`(hover: none) and (pointer: coarse)`), so a tablet with an external keyboard
is treated as touch and Enter always breaks the line. Sending there needs the
button or Ctrl/Cmd+Enter. Telling a detached keyboard apart from a soft one is
a change to the shared helper, so it belongs to the Inbox and webchat composers
too, not to this feature.

The history keyword is a case-insensitive substring match (`ILIKE`) that
respects diacritics: `khoa hoc` does not find `khoá học`. Accent-insensitive
search is a separate change — `CREATE EXTENSION unaccent` plus a functional
`gin_trgm_ops` index on `unaccent(content)`, and normalising the keyword in the
service — and has not been made.

The old `/space/{workspaceId}/master-agent` page is gone (it redirects to the
workspace home) and its sidebar entry was removed.

### Permissions

Two flags in `workspaceMemberPermissionsSchema`, normalized by
`normalizeMasterAgentPermissions` (`packages/business/src/master-agent/permissions.ts`):

| Level | Gives |
|---|---|
| `masterAgentUse` | Sees the launcher when the agent is ready, chats, decides their own session's pending actions. |
| `masterAgentManage` | Also edits the configuration (prompt, enabled, autoApproveDiff, model overrides) and manages AI providers/defaults. Implies `use`. |

`superAdmin` implies both; a stored row without the keys parses as `false`
(fail closed). The data migration backfilled `masterAgentManage`/`Use` for every
member that had `flows`, so nobody who could configure the agent lost access.

### The router (classify)

`decideMasterAgentRoute` runs before the turn and answers one structured
question:

```text
{ route: "chat" | "operate" | "off_topic",
  guideGroup?: "inbox-and-handover" | "contacts-and-pipelines" | "flows-and-automation" }
```

- Models: the agent's `classifyModels`, else the workspace Classify default,
  else the router is skipped (`no_models`).
- `chat` answers with the LLM models and **no tools**; `off_topic` sends a fixed
  localized reply with no model call; `operate` runs the full turn and preloads
  the named guide (the same text `get_guide` returns).
- **Fail-open**: no model, timeout (3s), error or an unparsable answer all route
  to `operate`. The router never decides approvals — HITL stays server-side in
  the catalog.

### Page context

`sendMessage` accepts an optional bounded `context: { page, resource?, id? }`
(`masterAgentPageContextSchema`; page ≤ 64, resource ≤ 32, id ≤ 64,
`[A-Za-z0-9_-]`). The launcher derives it from the pathname
(`features/master-agent/lib/page-context.ts`), and the worker injects it as a
one-line "Current page: …" note. **No resource data is sent**: the agent reads
the resource itself through the API with the caller's permissions, so a forged
context can only mislead the framing, never widen access.

### The catalog is the toolset

The agent is never handed hundreds of tools. It searches and inspects the
catalog through meta-tools:

- `search_tools` — full-text search over the catalog (rank + multilingual
  normalization live in the shared `packages/openapi-catalog` package).
- `inspect_tool` — exact-name lookup of one operation's usage description,
  input schema, method/path and approval policy before the agent builds
  arguments.
- `call_tool` — executes one operation by name.
- `get_guide` — returns the operational guide of a resource group
  (`inbox-and-handover`, `contacts-and-pipelines`, `flows-and-automation`) so
  the agent reads the procedure before its first mutation there.

The catalog itself is generated from `GET /api/public-spec.json`, parsed and
cached by `packages/openapi-catalog` (`createSpecLoader`) — the same package
the MCP server and the CLI now consume; there is exactly one implementation of
spec parsing, search ranking and tool execution. Operations under the
`masterAgent.*` prefix are excluded from the worker's catalog so the agent
cannot recursively start new turns of itself.

### The internal credential

The worker never holds a real `WorkspaceApiToken`. For each turn it mints a
short-lived credential (`mintMasterAgentCredential` in
`packages/business/src/master-agent/internal-credential.ts`): an HMAC-signed
token valid for five minutes carrying `workspaceId`, `sessionId`, the turn's
identity — `memberId` for a member-driven chat, `tokenId` when the message
arrived over a workspace token — and `purpose: "master-agent"`. It is signed
with the same `BETTER_AUTH_SECRET` the builder verifies it with; the worker
reads the secret from its own env (optional there — a turn without it fails
with a clear message instead of a confusing 401 loop).

`workspaceTokenAuthMidddleware` (three d's, invariant 1) recognizes the
credential in `apps/builder/src/lib/master-agent/resolve-master-agent-principal.ts`:

- a **member** turn resolves through `resolveWorkspaceAccess` (invariant 19,
  so support sessions work) and the member's permissions are derived into the
  same scope list a workspace token would carry — a member without `contacts`
  can't read contacts even through the agent. A non-superAdmin member
  credential additionally shares the mobile **reviewed-route allowlist**
  (`MOBILE_MEMBER_ROUTES` in `apps/builder/src/lib/mobile-auth/member-route-allowlist.ts`):
  the public router's hundreds of operations are written for workspace-level
  tokens, and only the reviewed ones apply member scoping (assigned contacts,
  PII masking) in their handler, so everything else is a hard 403 — the model
  sees the error as an ordinary tool result. A `superAdmin` member is exempt:
  their derived scopes are the unrestricted token, the same privilege their
  own UI session already has;
- a **token** turn acts with exactly the scopes of the originating token;
- a credential for another workspace, an expired credential, or a tampered
  payload is rejected before any service call.

The crypto lives behind the subpath `@inboxos.io/business/master-agent/internal-credential`
so node:crypto never enters the builder's Edge router graph (invariant 25).

### Argument validation

`call_tool` checks the arguments against the operation's `inputSchema` before
it does anything with a side effect. The order in `runCatalogTool` is fixed:

1. **strip `_confirm`** — the human-only argument never reaches a validator or
the API;
2. **`prepareToolExecution`** — nullable-required completion, missing-field
preflight and contact-identifier normalization (a bare `123` becomes
`id:123`);
3. **validate** — `validateToolArguments` from
`@inboxos.io/openapi-catalog/validate`, compiled by
`@earendil-works/pi-schema` (pinned `1.6.1`; JSON Schema draft 2020-12, no
eval, errors as JSON Pointers);
4. **hitl gate** — mint the credential and execute, or store a
`MasterAgentPendingAction`.

Validating *after* normalization is what keeps a correct call from being
rejected for the shape the normalizer was about to fix; validating *before*
the hitl gate is what guarantees a bad call neither reaches the API nor queues
an approval a human would then have to reject.

Errors go back to the model as the tool result — never as an exception — and
name the exact field so the fix is mechanical:

```text
Invalid arguments for "contacts_add_tags_by_name":
- /identifier: expected string (type)
- /tags/1: expected string (type)
Fix these fields and call call_tool again. No action was executed or queued.
```

At most ten issues are listed; the rest are summarized as `...and N more
error(s)`.

**Validation is strict (no coercion).** The arguments the model sends are the
arguments the API receives, and they must match what the spec documents. This
is a deliberate behaviour change for scalars the HTTP transport happens to
coerce: the public schemas declare pagination and other query values as
integers (`z.coerce.number()`), and a request carrying `"20"` still reaches
the API fine — but `call_tool` reports `/perPage: expected integer` and the
model retries once with a number. Coercing in the validator instead would be
worse in both directions: it would wave through `{ identifier: 123 }` for a
`type: "string"` field — the most common model mistake, and exactly the one
the pointers exist to catch — and it would queue a `MasterAgentPendingAction`
for a call the API then rejects after a human approved it. `inputSchema` is
the contract; the model reads it with `inspect_tool` before building
arguments. `apps/builder/__tests__/public-spec-mcp.test.ts` pins both
behaviours so neither flips silently.

**Cache.** Validators are compiled once per operation and memoized in a
`WeakMap` keyed by the `DynamicTool` object. The spec loader replaces every
tool object when the ETag revalidation returns a new document, so a refreshed
schema is compiled afresh and the old validators are collected with the old
tools. Keying by `operationId` instead would keep validating a refreshed
operation against the previous schema.

**Keywords.** The generated spec uses a small, pinned vocabulary
(`apps/builder/__tests__/public-spec-mcp.test.ts` holds the list and fails when
a new one appears). Two are worth naming:

- `format` is an **annotation**, not an assertion — no format map is passed to
  `compile`, which is draft 2020-12 behaviour. A malformed email reaches the
  API, whose own schema rejects it; the argument check must not become a
  second, drifting source of format rules. Pass `formats` from
  `@earendil-works/pi-schema/formats` if that ever needs to change.
- `x-native-type` is `@orpc/zod`'s marker for a JavaScript-only Zod type. The
  validator ignores unknown keywords, and the emitted `type` already describes
  the JSON value the API receives.

Keywords pi-schema does not assert (`contentMediaType`, `contentEncoding`,
`$vocabulary`, draft 2019-09 `$recursiveRef`) are not emitted by the spec
converter; if one appears, it is ignored the same way `x-native-type` is, and
the pinned-vocabulary test is where that decision gets made. A schema that
cannot compile does not make its operation uncallable: the call proceeds
unvalidated and the worker logs the reason (`[master-agent] argument validation
skipped: …`) — silence would be the real bug. The AC5 test compiles every
operation of the public spec, so that path should not be reachable.

The MCP server and the CLI do **not** use this validator: their hitl gate is
client-side by design, and changing their behaviour is out of scope for this
ticket.

## Human-in-the-loop confirmation

The server enforces the confirmation policy of every operation — taken from
its `x-mcp.hitlPolicy` in the spec — never the model:

| Policy | Behavior |
|---|---|
| `none` | Executes immediately. |
| `confirm_diff` | Executes immediately when `autoApproveDiff` is on; otherwise waits for approval. |
| `confirm_outbound` / `confirm_destructive` | **Always** waits for approval. |

"Waits for approval" means `call_tool` writes a `MasterAgentPendingAction`
row — operationId, args, policy, a snapshot of the resource's current state,
and the **frozen execution shape** (method, path template, param names, body
param names) — and returns a pending-approval notice to the model *without*
calling the API. The model's own `_confirm` argument is ignored entirely:
confirmation is a human decision made in the UI, and the MCP-style client-side
hitl gate is deliberately not replicated in the worker.

The chat renders each pending action as a card with the proposed args and the
current state, a Confirm/Reject pair, and an edit link to the resource
(`/<resource>/<id>` derived from the path template when it names exactly one
well-known id). Confirming replays the frozen execution verbatim — with a
credential minted for the **reviewer**, so the executed call carries the
reviewer's permissions — and the conditional `UPDATE ... WHERE status =
'pending'` is the single-winner guard: two simultaneous confirms can never run
the call twice, and a confirm racing an expiry loses cleanly. An approved call
that the API rejects settles as `failed`, terminal by design.

Pending actions expire lazily: rows older than 24 hours flip to `expired` the
next time anyone reads or writes the workspace's actions, and a new turn in
the same session supersedes the session's unanswered actions immediately.
There is deliberately no cleanup job.

### Session visibility

A session started by a member belongs to that member: another member reading
it would see API results fetched with the initiator's scopes (contact details,
message bodies) that their own permission flags may mask. The service enforces
this on both the send and the read path — a foreign session id is a 404, the
same as an unknown one. A superAdmin may review any session. A token-started
session binds to the exact `WorkspaceApiToken` that started it
(`createdByTokenId`): another token or member with the session id gets the
same 404, because the stored results may have been fetched with the first
token's scopes. Rows that can be bound to neither a member nor a real token
fail closed instead of becoming workspace-shared. The worker reads with
`asSystem: true`: the job it runs is exactly the turn it was handed. The
decision paths are bound the same way: a pending action inherits its session's
visibility, so only the principal who owns the session (or a superAdmin) may
confirm or reject it — knowing another principal's action id is not enough.
Member-owned message rows cascade on account deletion; an ownerless row is
never reinterpreted as a token session.

### Caller identity

- **Member (UI / mobile JWT)** — the turn and the confirm act with the
  member's own permissions.
- **Workspace API token** — the turn carries the real token id; a token
  revoked mid-session makes the next call a 401.
- **MCP OAuth** — the middleware folds the user into the synthetic id
  `oauth:<clientId>:<userId>`; the API extracts that user id so the turn acts
  as that member instead of minting a credential no token row can resolve.
- **Config writes** (`updateConfig`) require `masterAgentManage` for member
  callers — the prompt steers every member's turns and `autoApproveDiff`
  switches review off workspace-wide.
- **Starting a turn** (`sendMessage`, `listSessions`, `countPendingActions`)
  requires `masterAgentUse` for member callers: a member without it cannot
  open a chat, so no credential is ever minted for them.

## Public API surface

| Operation | Notes |
|---|---|
| `masterAgent.sendMessage` | Runs one turn. Scope: `automation`. Returns the session as it now stands (assistant row `pending`). |
| `masterAgent.getSession` | Messages (each assistant turn with its full trace) + pending actions of one session, workspace-scoped. |
| `masterAgent.listSessions` | The caller's own sessions, keyset-paginated (`cursor`/`limit`) and optionally narrowed by a message keyword (`q`, case-insensitive); superAdmin sees all. |
| `masterAgent.countPendingActions` | Approvals waiting in the caller's own sessions (the launcher badge). |
| `masterAgent.getConfig` / `masterAgent.updateConfig` | The configuration row (`llmModels`, `classifyModels` + resolved lists). |
| `masterAgent.confirmPendingAction` / `masterAgent.rejectPendingAction` | The review decision. Confirm executes server-side with the caller's identity. |

Private counterparts power the launcher panel and Settings → Master Agent under
the same service methods.

## Data model

- `MasterAgentMessage` — session history (workspace, sessionId, role, content,
  status, createdById / createdByTokenId owner binding).
- `MasterAgentConfig` — one row per workspace (`llmModels` on the physical
  `models` column, `classifyModels`, prompt, enabled, autoApproveDiff).
- `MasterAgentPendingAction` — approval queue (status `pending`/`approved`/
  `rejected`/`expired`/`failed`, frozen execution, result, decidedById,
  expiresAt).
- `MasterAgentTurnTrace` — one row per assistant turn: the turn's full trace in
  a `jsonb` column, unique on `messageId` (one trace per turn, reused by a
  retried write), cascading with both the workspace and the message.
- `WorkspaceAiDefaults` — one row per workspace: the Classify and LLM fallback
  lists every AI feature resolves against. Cascades with the workspace (its
  unique `workspaceId` index is the leading index the purge needs).

The three Master Agent tables ship in `*_master_agent` /
`*_master_agent_owner_binding`; the revamp adds
`*_master_agent_ai_defaults` (new table + `MasterAgentConfig.classifyModels`
with a real `DEFAULT '[]'`). That migration was generated and reviewed but
**not applied** — applying it needs the operator's approval.
`*_master_agent_turn_trace` adds `MasterAgentTurnTrace`; it was generated and
reviewed the same way, so applying it also waits for the operator.

### Full turn history (trace)

Product decision of 2026-11-27 (Jira CB-4, CB-12, CB-15): every turn, failed
ones included, keeps a **complete, replayable** history so the harness
(prompt, tools, guards) can be analysed and improved. This replaced the
earlier rule of storing only the turn text (implemented in CB-36).

- `MasterAgentTurnTrace.trace` holds the turn's conversation as JSON, every
  step in order (text, finish reason), every tool call with its arguments and
  its result or error, model and provider, `systemPromptVersion`, token usage,
  cost (`null` — providers do not report a price yet), step count, duration
  and the errors the turn hit (including provider failures it recovered from
  by falling back). The approval lifecycle stays in
  `MasterAgentPendingAction`.
- Every `completeTurn` branch writes a trace, so an unconfigured agent, an
  off-topic turn, a total provider failure and a crashed job all leave one.
  The write rides the same transaction as the message update.
- Credentials never reach a trace: `buildMasterAgentTurnTrace` redacts
  `Authorization`/cookie/API-key keys and scrubs `Bearer`/JWT/`ma_`/provider
  key shapes out of every string before the row is written
  (`packages/business/src/master-agent/trace.ts`).
- Size caps: **8 KiB per tool result** (truncated inline with
  `…[truncated, original N bytes]`) and **256 KiB per row** (steps dropped from
  the end, then the oldest messages; the cut is recorded in `truncated` with
  the payload's original size).
- `masterAgent.getSession` (public and private) returns each assistant
  message's trace; the owner/superAdmin read rules are unchanged.
- Trace rows carry `workspaceId`, are drained in bounded batches by the
  workspace purge, and cascade with the workspace (invariant 24).
- Open: retention period, whether traces from one workspace may improve the
  harness for all workspaces (they contain customer data, so this needs terms
  or consent and possibly anonymisation), and who may read them beyond the
  session's owner and a superAdmin.

## System prompt

The built-in prompt pins the timezone (`Asia/Saigon`, 24h `dd/MM/yyyy HH:mm`),
tells the agent to read the operational guide of a resource group before its
first mutation, to resolve ids with list/search operations instead of
guessing, to stop retrying an action once it is pending approval, and forbids
the `_confirm` argument outright. The workspace's extra `prompt` is appended.

## Tests

- `packages/business/src/master-agent/__tests__/service.test.ts` — send/config/
  pending-action lifecycle, single-winner claim shape, trace write beside the
  reply and trace attachment in `getSession`.
- `packages/business/src/master-agent/__tests__/trace.test.ts` — trace builder:
  step/tool-call order, credential scrubbing, the 8 KiB per-result and 256 KiB
  per-row caps, and failed-turn errors.
- `packages/database/__tests__/master-agent-turn-trace-schema.test.ts` — the
  trace table's columns, cascade FKs, FK/unique indexes and purge registration.
- `packages/business/src/master-agent/__tests__/internal-credential.test.ts` —
  mint/verify round trip, expiry, tampering, wrong secret, wrong purpose.
- `apps/worker/__tests__/master-agent.test.ts` — the consumer loop, hitl
  enforcement (outbound/destructive never reach HTTP unapproved,
  `confirm_diff` honors `autoApproveDiff`), `_confirm` stripping, argument
  validation (wrong args on both the run-now and approval branches:
  no API call, no pending action, JSON Pointers in the error), and the trace
  every branch writes (steps in order, provider failures, unconfigured agent).
- `packages/openapi-catalog/__tests__/validate.test.ts` — the validator:
  pointer paths, per-tool-object caching, `format` as annotation, the
  uncompilable-schema fallback, message formatting.
- `apps/builder/__tests__/public-spec-mcp.test.ts` — compiles the
  `inputSchema` of every operation in the generated public spec (worker and
  MCP variants) and pins the schema keyword vocabulary.
- `apps/builder/__tests__/master-agent-principal.test.ts` — credential
  resolution: cross-workspace forbidden, revoked token 401, permission-derived
  scopes.
- `apps/builder/__tests__/master-agent-confirm-execution.test.ts` — replay
  uses the frozen shape with the reviewer's credential; a lost claim race is
  a conflict and never executes.
- `apps/builder/__tests__/master-agent-public-api.test.ts` /
  `master-agent-private-api.test.ts` — 401/403, scope gating, config admin
  permission.
- `apps/builder/__tests__/master-agent-pending-action-card.test.tsx` — the
  card's decision UI and edit link.
