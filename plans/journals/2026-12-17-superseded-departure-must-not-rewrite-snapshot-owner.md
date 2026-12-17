---
title: Superseded departure must not rewrite snapshot owner
date: 2026-12-17
summary: "A stale departure event in the superseded-by-snapshot path could overwrite the newer snapshot's creatorId, upsert a placeholder owner, and inflate totalMember by one; cleanup-only departures no longer touch ownership."
---

# Superseded departure must not rewrite snapshot owner

## What happened

Reviewing the branch `feat/zalo-personal-group-events` found that `planZaloPersonalGroupEvent`
(`packages/business/src/zalo-personal-group/group-event.ts`) still ran the ownership branch of
`applyDeparture` when a departure event was older than the stored snapshot (`supersededBySnapshot`).
Because the snapshot is newer and owns `group.creatorId`, a delayed `remove_member` / `leave`
event listing the owner uid could:

- overwrite `creatorId` with the stale event's `creatorId` and upsert a placeholder owner;
- increment `added`, so `totalMember` became the refreshed provider total plus one (the
  `cleanupOnly` flag only suppressed `removed`);
- leave `needsReconcile` false when the replacement owner already existed, so nothing repaired it.

The stale-event branch without a replacement `creatorId` also cleared `creatorId` to null
(self-healing via `needsReconcile`, but still wrong for that transaction).

## Decision

`applyDeparture` now skips the creator-change block when `cleanupOnly` is true: a departure
superseded by a snapshot only removes carried-forward rows and prunes `adminIds`; ownership stays
with the newer snapshot. Added the regression test
`a superseded departure cannot change the snapshot owner or inflate the total` in
`packages/business/__tests__/zalo-personal-group-event-plan.test.ts` and updated the ordering
section of `docs/zalo-personal.md`.

## Verification

Ran the planner directly under Node 24 type stripping with an assertion script: it fails on the
pre-fix `group-event.ts` (`creatorId` became `u-9`, expected `u-owner`) and passes after the fix,
including the real (non-superseded) departure case. Vitest and Biome were not run locally because
the worktree has no installed dependencies; CI remains the verifier.

## Next steps

- Commit the change on `feat/zalo-personal-group-events` when authorized.
- The `metadataEventAt` migration still awaits PO approval before `db:migrate`.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
