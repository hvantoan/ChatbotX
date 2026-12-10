# Editions

How the **enterprise** feature set of InboxOS is unlocked.

- **Model:** the edition is the only signal. There is no license key to install,
  nothing to verify offline, and no call-home endpoint.
- **Audience:** operators choosing which edition to run.
- **Core module:** `packages/business/src/user/entitlements.ts`.

## Choosing an edition

Set one variable and restart:

```dotenv
NEXT_PUBLIC_EDITION=community   # default
```

| Edition      | Enterprise features | Intended for                                                       |
| ------------ | ------------------- | ------------------------------------------------------------------ |
| `community`  | No                  | Open-source self-hosting on the MIT feature set.                    |
| `enterprise` | Yes                 | Self-hosted deployments that bought the enterprise edition.         |
| `cloud`      | Yes                 | The hosted, billing-driven deployment (`/manage`, reseller flows).  |

`NEXT_PUBLIC_EDITION` is client-exposed, so the builder UI hides or shows
enterprise navigation from it — that is cosmetic only. Everything that matters
is enforced on the server.

## The server-side gate

```ts
// packages/business/src/user/entitlements.ts
export const hasEnterpriseFeatures = async (): Promise<boolean> =>
  isCloud() || isEnterprise()
```

`assertEnterpriseFeatures()` wraps it and throws a 403 `InboxOSException` with
code `enterpriseFeatureRequired`. Call it at the read or creation point of any
enterprise-only capability; `apps/` code never talks to the database directly.

The function stays `async` even though the check is local, so every caller keeps
awaiting it and a future remote entitlement source would not break the contract.

## What used to be here

Earlier versions verified an Ed25519-signed JWS license (`LICENSE_KEY`), an
optional online renewal endpoint (`LICENSE_REFRESH_ENABLED`,
`LICENSE_REFRESH_URL`), a startup assertion, an hourly refresh cron, and the
`scripts/license/` signing helpers. All of it is gone: the edition alone
unlocks the features, and nothing leaves the server.

The `License` table is still declared in the Drizzle schema
(`packages/database/src/schema/enterprise/license-model.ts`) but nothing reads or
writes it. It is kept so no `DROP TABLE` migration is needed; delete it in a
release that is allowed to ship a migration.

## Related notes

- Platform-admin authorization uses persisted `PlatformAdmin` rows in every
  edition. `PLATFORM_ADMIN_EMAIL` is only a one-time root-tenant provisioning
  input; startup (or creating a matching user) records the first row, and
  deleting that row stays effective after a restart.
- `SUPPORT_ACCESS_REQUIRE_CONSENT` defaults to `true`. Setting it to `false`
  takes effect only when `hasEnterpriseFeatures()` is true, so it cannot weaken
  a community installation.
