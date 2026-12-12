# AI Providers & workspace model defaults

Settings → **AI Providers** owns every AI provider and the two model lists the
whole product falls back to. It replaced the AI rows that used to sit inside
Settings → Integrations.

## Where things live

| Surface | Path |
| --- | --- |
| Tab | `/space/{workspaceId}/settings/ai-providers` |
| Provider rows | `/space/{workspaceId}/settings/ai-providers/<slug>` |
| Slugs | `openai`, `gemini`, `claude`, `deepseek`, `openrouter`, `muse`, `openai-compatible` |
| Old paths | `/space/{workspaceId}/settings/integrations/<same slug>` redirect here |

The rows come from `AI_PROVIDER_SETTINGS_REGISTRY`
(`apps/builder/src/features/ai-providers/settings-registry.ts`); the route
directory name and the accordion's active segment are the same string, so a
registry row without a page simply 404s instead of silently rendering nothing.

## The two workspace defaults

`WorkspaceAiDefaults` (one row per workspace) holds two ordered fallback lists
in the `AIAgentProviderModels` shape:

- **`classifyModels`** — cheap models for structured calls: the Master Agent
  router, AI handoff re-entry, comment moderation (which also covers TikTok
  high-intent detection).
- **`llmModels`** — reply models for anything that generates text: AI agents,
  the Master Agent, LLM flow steps.

### The resolution rule (one helper, everywhere)

`resolveModelList` (`packages/business/src/ai-defaults/resolve-models.ts`):

```text
override.length ? override
  : workspaceDefault[kind].length ? workspaceDefault[kind]
  : fallback ?? []
```

So a feature's own list always wins, an empty list inherits the workspace
default, and a consumer that used to have its own behavior (an AI agent whose
`models` drove handoff re-entry) passes its list as `fallback` — which is
exactly today's behavior when no workspace default is set.

Writes are validated: every entry must name a provider (or OpenAI-compatible
connection) that is **already connected** in that workspace, so a default can
never point at an integration nobody configured.

Public API: `aiProviders.getDefaults`, `aiProviders.updateDefaults`
(scope `automation`, `hitlPolicy: confirm_diff` for the write). Member callers
need `masterAgentManage` or `flows`.

## Dynamic model listing

`aiProviders.listModels` asks a connected provider for the models it currently
serves:

| Provider | Endpoint |
| --- | --- |
| OpenAI | `https://api.openai.com/v1/models` |
| OpenRouter | `https://openrouter.ai/api/v1/models` |
| DeepSeek | `https://api.deepseek.com/models` |
| Claude | `https://api.anthropic.com/v1/models` (`x-api-key`, `anthropic-version`) |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/models` (filtered to `generateContent`) |
| Muse | `https://api.meta.ai/v1/models` |
| OpenAI-compatible | `GET {baseURL}/models` (OpenAI standard) |

- **Never persisted.** A process-local cache with a 5-minute TTL absorbs repeat
  clicks; nothing is written to the database, because a provider's catalog is
  not a source of truth.
- **SSRF-guarded at fetch time.** The OpenAI-compatible base URL is
  workspace-supplied, so `assertPublicUrl` runs immediately before every
  request **and on every redirect hop** (DNS rebinding), with a 5s timeout, a
  1 MB response cap and manual redirect following.
- **Typed failures, no upstream bodies.** `notConnected`, `unauthorized`,
  `unsupported`, `ssrfBlocked`, `unreachable` map onto API error codes; the
  provider's own message is never echoed.
- **Manual fallback.** The picker keeps a free-text model id whenever the
  listing fails or returns nothing — `manualAllowed` is always true.

## Provider health (CB-79)

The fallback chain no longer retries a provider that is known to be broken.
Health is **passive**: it is derived from real call results at runtime. There
is no periodic probe job, no scheduler, and no extra request besides the manual
**Test connection** action.

### Exclusion rules (per workspace + provider)

| Kind | Trigger | Effect |
| --- | --- | --- |
| Permanent | The latest call failed with an invalid key / permission error (`isInvalidApiKeyError`: 401/403, Gemini 400 `API_KEY_INVALID`) | Skipped immediately in the chain — no backoff, no network call. Never recovers by time. |
| Temporary | 3 consecutive failures within 15 minutes (timeout, 5xx, 429, network) | Skipped for 10 minutes, then tried again automatically. A failure after that restarts the count at one. |

Errors that say nothing about the provider (`http_404`, `http_422`,
`context_length`, `empty_completion`, `tool_activity_without_text`) change no
state. One exclusion covers every AI agent and flow of the workspace, not one
agent.

### Recovery (clears the state immediately)

- one successful call from that provider;
- the workspace saves/updates that provider's connection (credentials);
- a successful manual **Test connection**.

### The chain never becomes empty

If every provider is excluded, the first one in the configured order is still
tried: a failed attempt beats an unanswered customer. CB-77's per-provider
backoff and CB-78's fallback/handoff logic are unchanged — they only consume
the filtered list.

### Storage

Redis only, keyed by workspace id + provider (`openaiCompatible:<integrationId>`
for each compatible connection), with the temporary TTL described above.
Nothing is added to the database, so no migration is involved. Redis failures
degrade to the full chain rather than breaking a reply.

### Surfaces

| Surface | Where |
| --- | --- |
| `aiProviders.health` | `GET /v1/ai-providers/health` — per-provider state, `usableCount`, `warning` |
| `aiProviders.testConnection` | `POST /v1/ai-providers/test-connection` — cheapest real request, overwrites the state |
| Settings → AI Providers | A banner when at most one provider is usable, a health dot on each row, and a **Test connection** button per provider |

The UI calls the same `aiProviderHealthService` methods as the public API. Both
operations are `visibility: "hidden"` in MCP, so agents reach them through
`search_tools`/`call_tool` without growing the default tool set.

The warning banner appears only when the workspace has at least one configured
provider and at most one of them is usable; a workspace with no provider at all
sees no banner (it has nothing to fall back to yet).

## Consumers

| Consumer | Kind | Its own list is |
| --- | --- | --- |
| Master Agent router | classify | `MasterAgentConfig.classifyModels` (override) |
| Master Agent replies | llm | `MasterAgentConfig.llmModels` (override) |
| AI handoff re-entry | classify | the agent's `models` (fallback) |
| Comment moderation / TikTok high-intent | classify | the agent's `models` (fallback) |
| AI agent replies, flow LLM steps | llm | the agent/step's own `models` (override) |
| Conversation context summarizer | llm | the agent's `models` (override) |

## Settings → Master Agent

`/space/{workspaceId}/settings/master-agent` edits the agent's own overrides on
top of these defaults. An empty list shows the inherited value read-only, so
the effective model is never a mystery. Writable only with
`masterAgentManage`.

## Migration

`packages/database/drizzle/<ts>_master_agent_ai_defaults/`:

```sql
CREATE TABLE "WorkspaceAiDefaults" (… "classifyModels" jsonb DEFAULT '[]'::jsonb NOT NULL,
                                     "llmModels" jsonb DEFAULT '[]'::jsonb NOT NULL);
ALTER TABLE "MasterAgentConfig" ADD COLUMN "classifyModels" jsonb[] DEFAULT '[]'::jsonb[] NOT NULL;
CREATE UNIQUE INDEX "WorkspaceAiDefaults_workspaceId_key" …;
ALTER TABLE "WorkspaceAiDefaults" ADD CONSTRAINT … FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;
```

The workspace cascade plus the unique `workspaceId` index is what the purge
needs (invariant 24); the column defaults are real (not the phantom
`jsonb().default(sql\`[]\`)` shape), so an insert that omits them still succeeds.
**The migration has not been applied** — running `db:migrate` needs the
operator's explicit approval.

## Tests

- `packages/business/src/ai-defaults/__tests__/` — resolution precedence,
  connection validation.
- `packages/business/src/ai-model-catalog/__tests__/service.test.ts` — each
  provider's parse, unauthorized/unreachable/notConnected mapping, SSRF block
  before any request.
- `apps/builder/__tests__/ai-providers-public-api.test.ts` — gates, selector
  validation, error mapping.
- `apps/builder/__tests__/ai-providers-model-picker.test.tsx` — picker states
  (loading / list / error → manual).
- `packages/business/src/ai-provider-health/__tests__/rules.test.ts` — the
  exclusion rules in isolation: a rejected key is permanent, 3 failures in 15
  minutes exclude for 10, the count restarts after that, all-excluded still
  returns the first provider, and the banner flag flips at one usable provider.
- `packages/business/src/ai-provider-health/__tests__/service.test.ts` — the
  Redis-backed service: filtering, recording a permanent/temporary failure,
  clearing on success or a test, and the OpenAI-compatible probe.
- `apps/builder/__tests__/ai-providers-health-api.test.ts` — the two public
  procedures: permission gates, selector validation, and a failed probe
  returning data instead of an HTTP error.
