# Release flow: version bump, `beta`, `stg`, production

`beta` is the repository's default integration branch: feature and fix PRs
target `beta`. Once a version is verified stable on `beta`, promote it with a
PR from `beta` to `main`; a merge to `main` **is** a release. Nothing is tagged
by hand, no one edits a version in a pull request, and `stg` is a real branch
that always points at the newest release commit. Production never follows a
branch: it pins an explicit `vX.Y.Z` image tag and a rollback is "name the
previous tag".

Workflow: [`.github/workflows/auto-release.yml`](../../.github/workflows/auto-release.yml).
Resolver: [`scripts/release/lib.mjs`](../../scripts/release/lib.mjs) (pure
logic, unit-tested in `scripts/release/__tests__/`).

## The pipeline

```mermaid
flowchart TD
  PRB["PR to beta (default branch)<br/>ci.yml: lint, types, 8 test shards"] --> MERGEB["merge to beta"]
  MERGEB --> BETAIMG["release.yml<br/>:beta images + beta stack"]
  BETAIMG --> STABLE{"verified stable on beta?"}
  STABLE -- yes --> PR["promotion PR beta -> main"]
  PR --> MERGE["merge to main"]
  MERGE --> GATE["auto-release.yml<br/>check job = ci.yml"]
  MERGE --> GUARD{"head commit says<br/>'chore(release):' or '[skip ci]'?"}
  GUARD -- yes --> STOPLOOP["stop (loop guard)"]
  GUARD -- no --> GATE
  GATE --> RESOLVE["resolve next version<br/>commits since last v* tag"]
  RESOLVE --> DRY{"dry_run?"}
  DRY -- yes --> PRINT["print version + changelog<br/>push nothing"]
  DRY -- no --> TAGGUARD{"vX.Y.Z exists?"}
  TAGGUARD -- "exists on another commit" --> FAIL["fail loudly"]
  TAGGUARD -- "no (or resuming)" --> BUMP["write version into<br/>root + 7 apps/*/package.json<br/>prepend CHANGELOG.md"]
  BUMP --> COMMIT["commit 'chore(release): vX.Y.Z [skip ci]'<br/>push to main"]
  COMMIT --> TAG["annotated tag vX.Y.Z<br/>push"]
  TAG --> REL["GitHub Release<br/>(body = changelog section)"]
  TAG --> IMG["dispatch release.yml<br/>images :X.Y.Z + :latest"]
  TAG --> NPM["dispatch publish-cli.yml<br/>publish-inboxos-mcp.yml"]
  REL --> STG["fast-forward stg<br/>git push origin SHA:stg"]
  IMG --> STGPULL["staging server:<br/>docker compose pull + up -d"]
  NPM --> STGPULL
  STG --> STGPULL
  STGPULL --> PROD{"promote?"}
  PROD -- yes --> PIN["set INBOXOS_*_IMAGE=...:vX.Y.Z<br/>pull, up -d, migrate if schema changed"]
  PROD -- "rollback" --> PINOLD["set the previous vX.Y.Z<br/>pull, up -d"]
```

`release.yml` has four entry points (`v*` tag → versioned image + `latest`,
`main` → `:main`, `stg` → `:stg`, `beta` → `:beta`). The release commit carries
`[skip ci]`, so `:main` lags the tag by exactly that commit; `:main` is a
convenience tag, never a deployment target.

## Version rule

The next version is computed from the commits since the newest reachable `v*`
tag:

| Commit | Bump |
| --- | --- |
| `feat(scope)!: …`, `fix!: …`, or a `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer | **major** |
| any `feat` | **minor** |
| everything else — `fix`, `chore`, `ci`, `docs`, a merge commit, a subject that is not conventional | **patch** |

Precedence is major > minor > patch. A merge commit or an unconventional
subject is a patch-level change; a release never fails because a subject could
not be parsed.

The same rule builds `CHANGELOG.md`: `feat` → **Added**, `refactor`/`perf` and
the remaining conventional types (plus merge and unconventional subjects) →
**Changed**, `fix`/`bugfix` → **Fixed**, and anything breaking is repeated in a
**Breaking Changes** list. The file is created on the first run if it does not
exist, always keeps `## [Unreleased]` at the top, and re-running the same
version is a no-op (that is what makes the workflow safe to re-run).

### Read the dry run before a breaking change ships

`auto-release.yml` resolves **major** whenever a merged commit carries `!`.
Two commits already in `main` do: `3df335f` `feat(license)!: remove enterprise
license verification and keys` and `ec7f9cf` `feat(license)!: enable enterprise
on a self-signed license without vendor call-home`. Counting only commit types
(21 `feat`, 11 `fix`, 3 `chore` since `v2.2.0`) gives 2.3.0, but the two `!`
markers make the same history a **3.0.0**. Run the dry run first and decide
deliberately:

```bash
gh workflow run auto-release.yml --ref main -f dry_run=true
gh run watch "$(gh run list --workflow=auto-release.yml -L1 --json databaseId -q '.[0].databaseId')"
```

The run summary and the `Resolve the release` step print the resolved version,
the bump level, the commit count and every breaking commit. Nothing is pushed,
tagged or published by a dry run.

## What a merge to `main` produces

1. A `chore(release): vX.Y.Z [skip ci]` commit on `main` touching the root
   `package.json`, all seven `apps/*/package.json` and `CHANGELOG.md`.
2. An annotated tag `vX.Y.Z` on that commit.
3. A GitHub Release whose body is the new changelog section.
4. Images `:X.Y.Z` and `:latest` for all six apps (`release.yml`, dispatched on
   the tag).
5. `@hvantoan/inboxos@X.Y.Z` and `@hvantoan/inboxos-mcp@X.Y.Z` on npm, under
   the `latest` dist-tag (`publish-cli.yml`, `publish-inboxos-mcp.yml`,
   dispatched with the version so a re-run of an older tag stays truthful).
6. `stg` fast-forwarded to the release commit.

A tag pushed with the workflow's `GITHUB_TOKEN` does not start other workflows,
which is why the publishers are dispatched explicitly instead of relying on the
tag event.

### Guard rails

- **Loop guard** — the release commit says `chore(release): … [skip ci]`; the
  workflow skips itself (and `release.yml`) for it.
- **Tag guard** — an existing `vX.Y.Z` fails the job, unless it already
  contains the commit being released (a re-run of the same release resumes
  instead of bumping again).
- **Concurrency** — one `auto-release` group, `cancel-in-progress: false`, so
  two merges cannot resolve and push the same version.
- **`stg` never force-pushed** — a rejected fast-forward fails the job loudly,
  which is the difference between a red build and a `:stg` image that silently
  rots.
- **Quality gate** — the `check` job reuses `ci.yml`, so no tag is cut from a
  commit that has not passed lint, types and the test shards.

## `stg`: pre-production

`stg` is a plain fast-forward of `main`, updated by every release. It exists so
that the staging server pulls a published, typed-checked, tested build rather
than whatever happens to be on a laptop.

Staging server (compose files already in the repo):

```bash
git pull --ff-only            # gets the compose files, not the code to build
STACK_IMAGE_TAG=stg ./scripts/stack-up.sh --stg
```

`--stg` runs `ghcr.io/<owner>/inboxos-{builder,worker,realtime,javascript-executor}:stg`
(`STACK_IMAGE_NS` / `STACK_IMAGE_TAG` override the namespace and tag). It is
preferred over `--build` because the four images need ~16 GB to compile. A
staging deploy names no version: it follows `:stg`, which the release just
moved.

## `beta`: dev/test environment

`beta` is the repository's default branch and a long-lived integration branch
for the dev/test stack on server 96 (`192.168.1.96`, managed from the local
Coolify at `http://localhost:8000`). Feature and fix PRs target `beta`; it is
independent of `main`: merge PRs into `beta` to test code before a release, and
nothing reaches production from it.

1. A merge into `beta` runs `ci.yml` (quality gate) then `release.yml` builds
   and pushes all six images as `:beta`.
2. Coolify project `InboxOS Beta`, service `inboxos-beta` on server `runner96`
   runs a copy of `infas/docker-compose.prod.yml` with the five app images
   pinned to `ghcr.io/hvantoan/inboxos-*:beta`, a fresh database/volumes, and
   its own `.env` (including `NEXT_PUBLIC_BUILDER_URL` and `BETTER_AUTH_URL` =
   `http://inboxos-beta.192.168.1.96.sslip.io:3000`).
3. That service includes a `watchtower` container with
   `WATCHTOWER_LABEL_ENABLE=true` and `WATCHTOWER_SCOPE=inboxos-beta`. The five
   app containers carry the matching watchtower labels, so Watchtower polls
   GHCR every 60 seconds and restarts them when `:beta` changes.
4. Entry point: nginx in the stack on port 3000 proxies `/` to `builder:3000`
   and `/ws` to `realtime:1999`. It resolves those names through Docker's
   embedded DNS with a 10-second cache, so Watchtower replacing a container
   cannot leave nginx on a stale IP. RustFS is published on port 9200 for
   browser uploads; `NEXT_PUBLIC_STORAGE_URL` is `http://192.168.1.96:9200/chatbotx`.
5. The builder runs with `RUN_DB_MIGRATE=true`, so pending migrations apply on
   every start. `inboxos-mcp:beta` is published by CI but is not part of this
   stack.
6. `builder` sets `HOSTNAME=0.0.0.0` so Next.js binds every interface.
   Watchtower copies a container's environment when it recreates it, so Docker's
   default `HOSTNAME` (the old container ID) would otherwise leave Next.js
   listening on an address that no longer matches the replaced container.

Rollback: revert the offending PR on `beta` and let the next merge publish a
new `:beta` image, or pin the affected service to an earlier `:beta` digest in
the service compose and redeploy; because `:beta` is a moving tag, production
is never pointed at it.

### Promote a stable beta to main

`main` is release-only. After verifying the beta stack, open a PR from `beta`
to `main` and merge it to cut the next release. Do not open feature PRs against
`main` or promote unverified work.

```bash
gh pr create --base main --head beta \
  --title 'chore(beta): promote stable beta to main' \
  --body 'Promote verified stable beta to main.'
```

The promotion PR title must be conventional, must **not** start with
`chore(release):`, and must not contain `[skip ci]` — those gate the
auto-release loop guard.

## Production: pinned version tags

Production **never** runs `:main`, `:latest` or `:stg`. It pins one explicit
version, so what is deployed is readable from the deployment config and a
rollback is a one-line change.

`infas/docker-compose.prod.yml` takes a per-service image reference:

```env
INBOXOS_BUILDER_IMAGE=ghcr.io/<owner>/inboxos-builder:v2.3.0
INBOXOS_WORKER_IMAGE=ghcr.io/<owner>/inboxos-worker:v2.3.0
INBOXOS_REALTIME_IMAGE=ghcr.io/<owner>/inboxos-realtime:v2.3.0
INBOXOS_JS_EXECUTOR_IMAGE=ghcr.io/<owner>/inboxos-javascript-executor:v2.3.0
INBOXOS_ZALO_PERSONAL_GATEWAY_IMAGE=ghcr.io/<owner>/inboxos-zalo-personal-gateway:v2.3.0
```

(`INBOXOS_<SVC>_IMAGE` is the variable the compose file reads; the older
`CHATBOTX_<SVC>_IMAGE` still works. The `:latest` tag points at the same
digest as the version tag, but pin the version — `latest` moves.)

### Promote

```bash
# 1. Bump the five image references to the release you want to ship.
$EDITOR .env

# 2. Fetch and restart only what changed.
docker compose --env-file .env -f infas/docker-compose.prod.yml pull
docker compose --env-file .env -f infas/docker-compose.prod.yml up -d

# 3. Run migrations when the release shipped one (see below).
```

`scripts/deployment/upgrade.sh` is the older shortcut: it pulls and restarts
`builder`, `worker` and `realtime` in place. It reads whatever image references
the env file already has, so set them first.

Run migrations **only when the release changed the schema**: the changelog
section names the migration, and `packages/database` carries the SQL. Apply it
from the builder container with the same command the stack uses:

```bash
docker compose --env-file .env -f infas/docker-compose.prod.yml \
  exec builder pnpm --filter @inboxos.io/database db:migrate
```

### Rollback

Set the five references back to the previous release's tag, then `pull` and
`up -d` again. Rolling back the code does **not** roll back a migration: a
release that dropped or rewritten a column needs its own down-migration or a
restore, so check the schema note in the changelog before promoting.

## Which version is running

The builder image carries its own build identity, so a deployment can be
checked without reading the compose file or the container's image tag. The
release workflow passes `APP_VERSION` and `APP_COMMIT` as build args; the
builder Dockerfile turns them into environment variables of the same name.

| Image built from | `APP_VERSION` | Example |
| --- | --- | --- |
| a `vX.Y.Z` tag | the tag without `v` | `2.5.1` |
| a push to `main` or `stg` | `package.json` version + `+<short sha>` | `2.5.0+b1aeb2a` |
| no build args (Coolify, plain `docker build`) on a tag | the tag without `v` | `1.2.0` |
| no build args, not on a tag | root `package.json` version + `+<short sha>` | `2.11.0+b1aeb2a` |
| no build args and no git metadata (local `pnpm dev`) | root `package.json` version, or `dev` outside an image | `2.11.0` / `dev` |

Coolify and plain `docker build` do not pass build args: the `version` build
stage runs `apps/builder/docker/resolve-version.sh` on the repository's `.git`
(`git describe --tags --abbrev=0`), so a build of tag `v1.2.0` reports `1.2.0`
and a non-tag commit reports `package.json` version + short sha. If tags are
not present in the clone, it falls back to the `package.json` version; the
commit comes from Coolify's `SOURCE_COMMIT` when present.

A `main` build is made from the commit **before** the release bump (the bump
commit carries `[skip ci]`), so its `package.json` still holds the previous
release. `2.5.0+b1aeb2a` therefore means "built after 2.5.0, from commit
`b1aeb2a`", not "2.5.0 exactly".

The value is shown under the Help menu in the workspace sidebar (hover for the
commit) and returned by `GET /api/health` as `version` and `commit`:

```bash
curl -s https://<builder-host>/api/health
# {"status":"healthy","timestamp":"…","service":"builder","version":"2.5.1","commit":"309b806"}
```

Only the builder image is stamped; the worker, realtime and other images do not
report a version.

## Checklist for a release

- [ ] `ci.yml` green on the merged commit (`auto-release`'s `check` job).
- [ ] `auto-release.yml` run: bump commit, tag, GitHub Release, `stg`
      fast-forward.
- [ ] Images `:X.Y.Z` and `:latest` published for all six apps.
- [ ] npm `@hvantoan/inboxos@X.Y.Z` and `@hvantoan/inboxos-mcp@X.Y.Z` published.
- [ ] Staging pulled `:stg` and exercised the release.
- [ ] Production image references bumped to `vX.Y.Z`, migration applied if the
      schema moved.
