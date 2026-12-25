# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases before `v2.2.0` are described in the GitHub Releases. From this file
on, every merge to `main` prepends a generated section here; see
[docs/deploy/release-flow.md](docs/deploy/release-flow.md). Do not edit it by
hand — the generator owns it, and a re-run rewrites the same version in place.

## [Unreleased]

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
