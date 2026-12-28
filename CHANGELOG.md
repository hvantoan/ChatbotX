# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases before `v2.2.0` are described in the GitHub Releases. From this file
on, every merge to `main` prepends a generated section here; see
[docs/deploy/release-flow.md](docs/deploy/release-flow.md). Do not edit it by
hand — the generator owns it, and a re-run rewrites the same version in place.

## [Unreleased]

## [2.14.0] - 2026-12-28

### Added

- **inbox**: add bot status icon next to contact name (#102) ([`5367139`](https://github.com/hvantoan/ChatbotX/commit/5367139))
- **ai-turn**: add typing status, fallback reasons, and draft retry (#99) ([`d2b5b9d`](https://github.com/hvantoan/ChatbotX/commit/d2b5b9d))

### Changed

- Merge pull request #103 from hvantoan/beta ([`f1de7e5`](https://github.com/hvantoan/ChatbotX/commit/f1de7e5))

### Fixed

- **ai-providers**: remove redundant autoReply gate from runtime and UI (#101) ([`f5c9d34`](https://github.com/hvantoan/ChatbotX/commit/f5c9d34))
- **ai-pause**: reply on resume and show feedback when no unreplied message (#100) ([`f515beb`](https://github.com/hvantoan/ChatbotX/commit/f515beb))

## [2.13.0] - 2026-12-27

### Added

- **inbox**: add collapsible info panel, group view, and media lightbox (#97) ([`73d860f`](https://github.com/hvantoan/ChatbotX/commit/73d860f))

### Changed

- Merge pull request #98 from hvantoan/beta ([`4aab773`](https://github.com/hvantoan/ChatbotX/commit/4aab773))

### Fixed

- **zalo-personal**: store group messages when auto-reply is filtered (#96) ([`6673294`](https://github.com/hvantoan/ChatbotX/commit/6673294))

## [2.12.2] - 2026-12-27

### Changed

- Merge pull request #95 from hvantoan/beta ([`e4ef03b`](https://github.com/hvantoan/ChatbotX/commit/e4ef03b))
- Merge pull request #93 from hvantoan/chore/auto-deploy-prod ([`ab044c7`](https://github.com/hvantoan/ChatbotX/commit/ab044c7))
- **deploy**: auto-deploy release tags to production ([`2c20655`](https://github.com/hvantoan/ChatbotX/commit/2c20655))

### Fixed

- **master-agent**: handle empty replies and pass createdAt on fallback activity (#94) ([`f5aed51`](https://github.com/hvantoan/ChatbotX/commit/f5aed51))

## [2.12.1] - 2026-12-27

### Changed

- Merge pull request #92 from hvantoan/beta ([`51eb333`](https://github.com/hvantoan/ChatbotX/commit/51eb333))

### Fixed

- **conversations**: reply immediately to unreplied messages on bot enable (#91) ([`609a777`](https://github.com/hvantoan/ChatbotX/commit/609a777))

## [2.12.0] - 2026-12-27

### Added

- **ai**: add incremental RAG L1/L2 style learning and inbox copilot (#89) ([`ac9145f`](https://github.com/hvantoan/ChatbotX/commit/ac9145f))
- **ai-providers**: add unified model catalog and redesign workspace defaults (#87) ([`cd0db24`](https://github.com/hvantoan/ChatbotX/commit/cd0db24))

### Changed

- Merge pull request #90 from hvantoan/beta ([`82c9a8d`](https://github.com/hvantoan/ChatbotX/commit/82c9a8d))
- Merge pull request #86 from hvantoan/docs/beta-default-flow ([`623c186`](https://github.com/hvantoan/ChatbotX/commit/623c186))
- **deploy**: make beta the default branch and document stable releases ([`2d65b67`](https://github.com/hvantoan/ChatbotX/commit/2d65b67))
- Merge pull request #85 from hvantoan/docs/beta-builder-hostname ([`0123be3`](https://github.com/hvantoan/ChatbotX/commit/0123be3))
- **release**: record beta builder hostname setting ([`8fd54db`](https://github.com/hvantoan/ChatbotX/commit/8fd54db))
- Merge pull request #83 from hvantoan/docs/beta-nginx-dns ([`b37b93d`](https://github.com/hvantoan/ChatbotX/commit/b37b93d))
- **release**: note beta nginx re-resolves upstreams ([`cea127a`](https://github.com/hvantoan/ChatbotX/commit/cea127a))
- Merge pull request #82 from hvantoan/docs/beta-env-notes ([`db1d790`](https://github.com/hvantoan/ChatbotX/commit/db1d790))
- **release**: clarify beta migrations and rollback ([`ee74cc7`](https://github.com/hvantoan/ChatbotX/commit/ee74cc7))
- Merge pull request #81 from hvantoan/ci/beta-release ([`a6e8b82`](https://github.com/hvantoan/ChatbotX/commit/a6e8b82))
- **release**: sync agent instructions for beta rules ([`2e22ae0`](https://github.com/hvantoan/ChatbotX/commit/2e22ae0))
- **release**: publish beta images on merge to beta ([`2880c8c`](https://github.com/hvantoan/ChatbotX/commit/2880c8c))

## [2.11.2] - 2026-12-25

### Fixed

- **ai**: request 1536 dimensions for OpenAI-compatible embeddings (#84) ([`30a9441`](https://github.com/hvantoan/ChatbotX/commit/30a9441))

## [2.11.1] - 2026-12-25

### Fixed

- **builder**: resolve image version from git tag when build args are absent (#80) ([`a28af86`](https://github.com/hvantoan/ChatbotX/commit/a28af86))

## [2.11.0] - 2026-12-25

### Added

- **contacts**: select all matching contacts for bulk actions (#79) ([`52b9b1f`](https://github.com/hvantoan/ChatbotX/commit/52b9b1f))

## [2.10.0] - 2026-12-17

### Added

- **zalo-personal**: ingest group events and reconcile member rosters (#77) ([`001959d`](https://github.com/hvantoan/ChatbotX/commit/001959d))

## [2.9.0] - 2026-12-16

### Added

- **zalo-personal**: persist group members with DB-first API and UI (#74) ([`3f94ca8`](https://github.com/hvantoan/ChatbotX/commit/3f94ca8))

## [2.8.0] - 2026-12-13

### Added

- **builder**: show AI provider health and add a test-connection action ([`e2b7a62`](https://github.com/hvantoan/ChatbotX/commit/e2b7a62))
- **worker**: skip unhealthy providers in the reply fallback chain ([`e2408c4`](https://github.com/hvantoan/ChatbotX/commit/e2408c4))
- **business**: track AI provider health in Redis and clear it on save ([`041191d`](https://github.com/hvantoan/ChatbotX/commit/041191d))

### Changed

- **worker**: stub provider health in reply-path suites and keep it best-effort ([`e1e6223`](https://github.com/hvantoan/ChatbotX/commit/e1e6223))
- document AI provider health rules and the new CLI commands ([`4193f18`](https://github.com/hvantoan/ChatbotX/commit/4193f18))

### Fixed

- **builder**: classify the AI provider test-connection action in the API parity manifest (#73) ([`f11a139`](https://github.com/hvantoan/ChatbotX/commit/f11a139))
- **business**: return the exact health overview shape and repair the service test mocks ([`817094c`](https://github.com/hvantoan/ChatbotX/commit/817094c))

## [2.7.2] - 2026-12-12

### Fixed

- **zalo-personal**: retry webhook delivery and enrich group info (#69) ([`bd37e57`](https://github.com/hvantoan/ChatbotX/commit/bd37e57))

## [2.7.1] - 2026-12-12

### Changed

- forbid code comments except Vietnamese JSDoc (#70) ([`6688535`](https://github.com/hvantoan/ChatbotX/commit/6688535))

## [2.7.0] - 2026-12-12

### Added

- **builder**: show the deployed version in the sidebar and /api/health (#68) ([`c3cb01a`](https://github.com/hvantoan/ChatbotX/commit/c3cb01a))

## [2.6.0] - 2026-12-12

### Added

- **worker**: sweep and re-answer unanswered customer messages (CB-76) (#66) ([`781c6ed`](https://github.com/hvantoan/ChatbotX/commit/781c6ed))

## [2.5.1] - 2026-12-12

### Fixed

- **conversations**: keep the bot off until re-enabled when turned off manually (#67) ([`b1aeb2a`](https://github.com/hvantoan/ChatbotX/commit/b1aeb2a))

## [2.5.0] - 2026-12-11

### Added

- **i18n**: support only Vietnamese and English (#65) ([`edf8992`](https://github.com/hvantoan/ChatbotX/commit/edf8992))

## [2.4.0] - 2026-12-11

### Added

- **release**: bump the version and fast-forward stg on every merge to main (#64) ([`37b7607`](https://github.com/hvantoan/ChatbotX/commit/37b7607))
- **worker**: default reply, customer fallback message and human handoff when AI retries are exhausted (CB-78) (#63) ([`e387b8c`](https://github.com/hvantoan/ChatbotX/commit/e387b8c))
