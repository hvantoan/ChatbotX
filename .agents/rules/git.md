---
name: git
description: >-
  Commit message format (conventional commits enforced by lefthook),
  branch naming, and CHANGELOG.md conventions. Read before committing or
  opening a pull request.
---

# Git Conventions

## Commit Message Format

Enforced by `lefthook.yml` commit-msg hook. Pattern:

```
<type>(<scope>): <subject>
```

**Types:** `feat`, `fix`, `bugfix`, `refactor`, `docs`, `style`, `test`, `chore`, `ci`, `perf`, `build`, `revert`

**Examples:**
```
feat(auth): add OAuth2 login
fix: handle null response from API
chore(deps): bump next from 16.1.7 to 16.2.4
refactor(broadcast): remove reconcile sequence
```

- Subject must be ≤ 100 characters
- Use lowercase after the colon
- No period at the end

## Branch Naming

```
feat/<issue-or-description>
fix/<issue-or-description>
bugfix/<issue-or-description>
chore/<description>
refactor/<description>
```

Examples: `feat/instagram-channel`, `fix/whatsapp-webhook`, `bugfix/webhook-timeout`

Bot-generated branches (`dependabot/*`, `renovate/*`) are exempt from this convention and are skipped by the `post-checkout` hook.

## Working Branch

- **Never commit directly to `beta` or `main` (or `master`).** These branches only advance through merged PRs.
- Feature and fix branches start from updated `beta`.
- If the current branch is `beta` (or `main`/`master`) when you are about to commit, **create a new branch first** (`git checkout -b <type>/<description>` from `beta`, following the naming convention above), then commit onto that branch.
- **Never** push directly to `beta`/`main`/`master` and **never** force-push shared branches.

## Staging Rules

- **Never** use `git add -A` or `git add .` — stage specific files only
- **Never** commit `.env` files or any file containing secrets
- **Never** skip hooks (`--no-verify`)

### `stg` is machine-owned

- `stg` is a **fast-forward of `main`**, pushed by `auto-release.yml` once per
  release. Never force-push it, never merge into it, never commit on it.
- A rejected fast-forward fails the release job on purpose: `stg` holding a
  commit `main` does not is drift, and the fix is to reconcile it by hand, not
  to force the push. The `:stg` image serves pre-production testing.
- Production does **not** follow `stg` or `main`: it pins an explicit `vX.Y.Z`
  image tag. See `docs/deploy/release-flow.md`.

### `beta` is the default branch and dev/test integration branch

- `beta` is the repository's default branch: feature and fix PRs target it. It
  is a long-lived branch that only advances through merged PRs (never
  force-pushed). A merge into `beta` runs the quality gate and publishes the
  moving `:beta` images; it never bumps a version, tags, or updates `stg`.
- The beta stack on server 96 pulls `:beta` and Watchtower redeploys it when the
  image digest changes. See `docs/deploy/release-flow.md`.

### `main` is release-only

- Stable promotion happens through a PR from `beta` to `main` after `beta` is
  verified, and merging that PR cuts the release. Never open feature PRs against
  `main`.
- The promotion PR title must be conventional but must not start with
  `chore(release):` and must not contain `[skip ci]` — those are the
  auto-release loop guard.

### Versions and the changelog are machine-owned

- **Never** hand-edit the `version` field in the root `package.json` or in
  `apps/*/package.json`, and **never** cut a release tag by hand. A merge to
  `main` bumps every manifest, tags `vX.Y.Z`, writes `CHANGELOG.md`, publishes
  the images and npm packages, and fast-forwards `stg`.
- The bump level comes from the commit subjects since the last `v*` tag:
  `!`/`BREAKING CHANGE` → major, `feat` → minor, anything else → patch. Mark a
  breaking change with `!` (or a `BREAKING CHANGE:` footer) and the release
  follows; the dry run (`gh workflow run auto-release.yml -f dry_run=true`)
  prints the resolved version before anything is pushed.
- `CHANGELOG.md` is generated in Keep a Changelog format — edit the source
  commit rather than the changelog, which the next release rewrites.

## Pull Requests

- Keep PRs small and focused — one feature or fix per PR
- **PR title must follow the same format as commit messages:** `<type>(<scope>): <subject>` (lowercase after the colon, no trailing period, ≤ 100 chars). Scope is optional but preferred when the change is localized to one area. This is not enforced by a hook, so it must be applied manually/by the assistant when opening the PR.
- Reference the issue number in the PR title or body (e.g. `#414`)
- Run `pnpm lint` and `pnpm --filter <app> check-types` before opening a PR
- All user-facing strings must use `useTranslations()` — never hardcode labels

## After Merging

- Merging to `beta` publishes and tests the moving `:beta` images without
  cutting a release.
- Merging a stable promotion PR to `main` releases: `auto-release.yml` bumps
  the version in every manifest, prepends the generated section to
  `CHANGELOG.md` (Keep a Changelog format), tags `vX.Y.Z`, opens the GitHub
  Release, publishes the images/npm packages and fast-forwards `stg`.
- Do not edit `CHANGELOG.md` or a manifest version by hand — see
  `docs/deploy/release-flow.md`.
