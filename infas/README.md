# Infrastructure (`infas/`)

Docker Compose configurations for **ChatbotX** split cleanly between development and production.

- [`../docker-compose.dev.yml`](../docker-compose.dev.yml): local dev stack (`chatbotx`) — full app containers (`builder`, `worker`, `javascript-executor`, `realtime`) on top of the root infra compose (`postgres`, `redis`, `filesystem`, `adminer`, `mailhog`, `redis-ui`, profile `zalo-personal`). One-click entrypoint: [`../scripts/stack-up.sh`](../scripts/stack-up.sh).
- [`docker-compose.prod.yml`](./docker-compose.prod.yml): production stack (`chatbotx-prod`) without dev tools (`adminer`, `mailhog`, `redis-ui`), with internal-only DB/Redis/gateway ports, strict required env vars, `cap_drop: [ALL]`, `no-new-privileges:true`, `read_only: true` on isolated services, and memory/CPU resource limits.

## Usage

### Development — one click

```bash
./scripts/stack-up.sh            # env → build → up → migrate+seed → health check
./scripts/stack-up.sh --down     # stop everything
./scripts/stack-up.sh --reset    # wipe volumes + generated env, start fresh
```

The script generates `.env` (from `.env.example` with fresh secrets) and
`.env.docker` (container-side overrides: `postgres`/`redis`/`filesystem`/
`mailhog` hostnames) — no manual env editing needed. Migrations and the demo
seed run inside the builder container (`RUN_DB_MIGRATE`/`RUN_DB_SEED`).

To run only infrastructure while developing Node apps on the host via `pnpm dev`,
use the root compose (see `scripts/dev-up.sh`):

```bash
docker compose up -d postgres redis filesystem filesystem-init adminer mailhog redis-ui
```

### Production

```bash
docker compose --env-file ../.env -f infas/docker-compose.prod.yml up -d --build
```

All five application images are built locally from `apps/*/docker/Dockerfile`, so a fresh install needs no registry access (this repository's images must run the code in this checkout — the upstream `ghcr.io/chatbotxio/*` images do not contain fork-specific features such as `zalo-personal`). The built tag for each service can be overridden with its `INBOXOS_*_IMAGE` (the old `CHATBOTX_*_IMAGE` still works) variable.

The stack bundles `filesystem` (RustFS) for object storage, mirroring the root `docker-compose.yml`: point `S3_ENDPOINT` at `http://filesystem:9000`, `S3_BUCKET=chatbotx`, and reuse the `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY` values as the S3 credentials. The `public/` key prefix is anonymous-readable (channel media, avatars); everything else stays private. To use an external S3-compatible store (e.g. Cloudflare R2) instead, set `S3_*` to that endpoint — the `filesystem` services can then be left out.

> **Env gotcha:** `docker compose` interpolates `${VAR:?}` from the shell and the project-directory `.env` (i.e. `infas/.env`), **not** from the `env_file: ../.env` that containers receive. Run every command with `--env-file ../.env` (or copy the env to `infas/.env`) or `config`/`up` fails with `required variable ... is missing a value`:
>
> ```bash
> docker compose --env-file ../.env -f infas/docker-compose.prod.yml up -d --build
> ```

#### Public storage URL (`NEXT_PUBLIC_STORAGE_URL`)

Uploads and reads use two different URLs, which is why a misconfigured public
URL looks like a failed upload:

- **Upload** — the browser asks `/api/presigned-upload` for a URL signed against
  `S3_ENDPOINT`/`S3_BUCKET`, then `PUT`s the bytes straight to the bucket. That
  request never reaches the builder, so it keeps returning `200` even when reads
  are broken.
- **Read** — every stored object URL (avatars, logos, media, attachments) is
  built from `Tenant.storageUrl`, which comes from `NEXT_PUBLIC_STORAGE_URL` and
  otherwise falls back to `<APP_URL>/storage/`. `apps/builder/next.config.ts`
  only rewrites `/storage/:path*` when `NODE_ENV === "development"`, so on
  production that fallback has no route and returns `404`.

The symptom of a missing value is therefore: the upload succeeds, the `File` row
is written, and the object is present in the bucket, but the image never renders
and `GET <APP_URL>/storage/...` answers `404 Not Found`.

Pick the topology that matches your proxy:

- **Separate S3/RustFS domain** (e.g. `https://rustfs.example.com` behind a
  Coolify/Traefik host rule): set
  `NEXT_PUBLIC_STORAGE_URL=https://rustfs.example.com/chatbotx` — the endpoint
  plus the bucket, because the endpoint is path-style (`https://host/bucket/key`).
- **Same domain as the builder**: leave the variable empty and make the reverse
  proxy route `<APP_URL>/storage/*` to the bucket.

```bash
# Separate domain: public S3/RustFS host plus the bucket, because the
# endpoint is path-style (https://host/bucket/key)
NEXT_PUBLIC_STORAGE_URL=https://rustfs.example.com/chatbotx

# Same domain: no value at all, and the reverse proxy must map
# https://chatbot.example.com/storage/* to the bucket
# NEXT_PUBLIC_STORAGE_URL=
```

This value is a **browser-facing** URL: it must be publicly reachable, so never
point it at the internal `http://filesystem:9000`. Both `builder` and `worker`
inherit it through `x-storage-environment`, so set it and recreate those two
services:

```bash
docker compose --env-file ../.env -f infas/docker-compose.prod.yml up -d builder worker
```

> **Where to set it:** the anchor interpolates `${NEXT_PUBLIC_STORAGE_URL:-}`
> from the shell or from the file passed to `--env-file` (see the env gotcha
> above), and the resulting `environment:` entry **takes precedence over the
> container's `env_file`**. A value that only exists in `../.env` — while compose
> runs without `--env-file ../.env` — is therefore shadowed by the empty
> interpolation and reaches the container as `""`: the same silent 404 as not
> setting it at all. Put it in the file that `--env-file` points at (`../.env`
> here, or `infas/.env` when you rely on the project-directory file).

Verify against a real object key (copy one from the `File` table, or reuse the
key of an avatar you just uploaded):

```bash
# Must be 200 with the object's content-type
curl -I "https://rustfs.example.com/chatbotx/public/platform/<workspaceId>/avatar/<file>"

# If this returns 200 as well, a proxy is serving the fallback and the variable
# can stay empty; if it 404s, set NEXT_PUBLIC_STORAGE_URL as above.
curl -I "https://chatbot.example.com/storage/public/platform/<workspaceId>/avatar/<file>"
```

#### RustFS bucket CORS (browser uploads)

Browser uploads never pass through the builder: the client asks
`/api/presigned-upload` for a presigned URL and then `PUT`s the bytes straight to
the S3 endpoint. That cross-origin request needs CORS headers, and current
`rustfs/rustfs` images (build 2026-11-15 and later) ignore the old
`RUSTFS_API_CORS_ALLOW_ORIGIN` variable — they only answer with
`Access-Control-*` headers for a bucket that carries a CORS configuration
(`PutBucketCors`). A bucket without one still returns `200` to the preflight but
without any `Access-Control-Allow-*` header, so the browser blocks the `PUT` and
every browser upload fails.

Both `docker-compose.yml` and `infas/docker-compose.prod.yml` therefore apply the
bucket CORS from `filesystem-init`, right after the bucket is created. The step
is idempotent (`rc bucket cors set` replaces the config), so it runs again on
every `docker compose up` and survives volume/bucket recreation:

| Setting          | Value                                                        |
| ---------------- | ------------------------------------------------------------ |
| Allowed origins  | `RUSTFS_CORS_ALLOWED_ORIGINS`, comma separated (default `*`) |
| Allowed methods  | `GET, PUT, POST, HEAD, DELETE`                               |
| Allowed headers  | `*`                                                          |
| Expose headers   | `ETag`                                                       |
| Max age seconds  | `3600`                                                       |

`*` is safe here: browsers send no cookies to the S3 endpoint, so the presigned
URL itself is what authorises the request. Set `RUSTFS_CORS_ALLOWED_ORIGINS` to a
comma-separated origin list (`https://chatbot.example.com,https://admin.example.com`)
to restrict it. `RUSTFS_API_CORS_ALLOW_ORIGIN` is deprecated — it is still passed
for older images, which ignore the bucket config, but do not rely on it.

To repair a running server without redeploying the stack, run the script from
any machine with docker. Credentials come from the environment and are never
printed or passed on a command line:

```bash
S3_ENDPOINT=https://rustfs.example.com \
S3_BUCKET=chatbotx \
S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
  ./scripts/rustfs-cors.sh          # --list / --remove also supported
```

The script uses the S3 API (image `rustfs/rc`, override with `RC_IMAGE`), so it
works against the bundled RustFS and any S3-compatible store. `RUSTFS_*`
variables are accepted instead of `S3_*`.

Verify with a preflight — `access-control-allow-origin` must be in the response:

```bash
curl -si -X OPTIONS "$S3_ENDPOINT/$S3_BUCKET/public/probe.png" \
  -H 'Origin: https://chatbot.example.com' \
  -H 'Access-Control-Request-Method: PUT' \
  -H 'Access-Control-Request-Headers: content-type' \
  | grep -i access-control
```

> **Note:** In production, `zalo-personal-gateway` and `javascript-executor` are not published to host ports; `builder` and `worker` reach them over the internal Docker bridge network (`http://zalo-personal-gateway:3220`, `http://javascript-executor:3210`).

> **Zalo Personal sessions:** the gateway keeps logged-in sessions in memory only, so restarting it drops every account. The worker's `restoreZaloPersonalSessions` schedule (every minute) starts a session for each connected account the gateway no longer tracks, so the worker needs the same `ZALO_PERSONAL_GATEWAY_URL`/`ZALO_PERSONAL_GATEWAY_TOKEN` as the builder, plus `NEXT_PUBLIC_BROKER_URL` (or `NEXT_PUBLIC_BUILDER_URL`) reachable from the gateway, because that origin becomes the webhook URL. Until the restore runs (up to about a minute), sends fail with `409 session_not_connected` and can be resent. In the dev stack the gateway container runs the host's `apps/zalo-personal-gateway/dist` from a bind mount, so run `pnpm --filter zalo-personal-gateway build` and restart the container after changing gateway code.

#### Migrating existing attachments from RustFS to an external bucket

The bundled `filesystem` (RustFS) service keeps objects in a `filesystem-data-prod` volume. If you move `S3_*` to an external bucket (e.g. Cloudflare R2), the database keeps referencing the same object keys, so the objects must be copied to the new bucket — otherwise previously uploaded attachments and avatars stop opening after the switch.

1. Keep the old volume until verification passes:

   ```bash
   docker volume ls | grep filesystem-data-prod   # e.g. chatbotx-prod_filesystem-data-prod
   ```

2. Serve the old objects temporarily on the Docker host (the old compose created bucket `chatbotx`; credentials were `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY`):

   ```bash
   docker run --rm -d --name rustfs-old \
     -v chatbotx-prod_filesystem-data-prod:/data \
     -p 127.0.0.1:9000:9000 \
     rustfs/rustfs:latest server /data
   ```

3. Copy every object, preserving keys — e.g. with `rclone` using env-configured remotes:

   ```bash
   RCLONE_CONFIG_OLD_TYPE=s3 RCLONE_CONFIG_OLD_PROVIDER=Other \
   RCLONE_CONFIG_OLD_ENDPOINT=http://127.0.0.1:9000 \
   RCLONE_CONFIG_OLD_ACCESS_KEY_ID=$RUSTFS_ACCESS_KEY \
   RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY=$RUSTFS_SECRET_KEY \
   RCLONE_CONFIG_NEW_TYPE=s3 RCLONE_CONFIG_NEW_PROVIDER=Cloudflare \
   RCLONE_CONFIG_NEW_ENDPOINT=$S3_ENDPOINT \
   RCLONE_CONFIG_NEW_ACCESS_KEY_ID=$S3_ACCESS_KEY_ID \
   RCLONE_CONFIG_NEW_SECRET_ACCESS_KEY=$S3_SECRET_ACCESS_KEY \
   rclone sync old:chatbotx new:$S3_BUCKET --progress
   ```

4. Verify before switching: `rclone check old:chatbotx new:$S3_BUCKET` must report no differences, then set `S3_ENDPOINT`/`S3_BUCKET`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` for R2, restart the stack, and open a previously uploaded attachment in a conversation.

5. Only after verification: `docker rm -f rustfs-old`, and remove the old volume (`docker volume rm chatbotx-prod_filesystem-data-prod`) once you are confident nothing still references it.
