#!/usr/bin/env bash
# rustfs-cors.sh — apply the bucket-level CORS rules RustFS needs for direct
# browser uploads (presigned PUT) and public reads.
#
# Newer rustfs/rustfs images ignore RUSTFS_API_CORS_ALLOW_ORIGIN and only send
# Access-Control-* headers for a bucket that carries a CORS config, so a live
# server without one breaks every browser upload. This applies the same rules as
# `filesystem-init` in the compose files, on a running server, without a
# redeploy — through the S3 API using the `rustfs/rc` image (needs docker).
#
# Usage:
#   S3_ENDPOINT=https://rustfs.example.com \
#   S3_BUCKET=chatbotx \
#   S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
#     ./scripts/rustfs-cors.sh            # apply (idempotent replace)
#     ./scripts/rustfs-cors.sh --list     # print the current rules
#     ./scripts/rustfs-cors.sh --remove   # remove the bucket CORS config
#
# Env (first match wins):
#   S3_ENDPOINT | RUSTFS_ENDPOINT             default http://127.0.0.1:9000
#   S3_BUCKET | RUSTFS_BUCKET                 default chatbotx
#   S3_ACCESS_KEY_ID | RUSTFS_ACCESS_KEY      required
#   S3_SECRET_ACCESS_KEY | RUSTFS_SECRET_KEY  required
#   RUSTFS_CORS_ALLOWED_ORIGINS | CORS_ALLOWED_ORIGINS
#                                             default *, comma separated
#   RC_IMAGE                                  default rustfs/rc:latest
#
# Credentials are forwarded to the container through its environment, never as
# command-line arguments. Docs + preflight check: infas/README.md.
set -euo pipefail

action=apply
case "${1:-}" in
  "") ;;
  --list) action=list ;;
  --remove) action=remove ;;
  -h | --help)
    sed -n '2,30p' "$0"
    exit 0
    ;;
  *)
    printf 'rustfs-cors: unknown argument: %s\n' "$1" >&2
    exit 2
    ;;
esac

endpoint="${S3_ENDPOINT:-${RUSTFS_ENDPOINT:-http://127.0.0.1:9000}}"
bucket="${S3_BUCKET:-${RUSTFS_BUCKET:-chatbotx}}"
access_key="${S3_ACCESS_KEY_ID:-${RUSTFS_ACCESS_KEY:-}}"
secret_key="${S3_SECRET_ACCESS_KEY:-${RUSTFS_SECRET_KEY:-}}"
origins="${RUSTFS_CORS_ALLOWED_ORIGINS:-${CORS_ALLOWED_ORIGINS:-*}}"
image="${RC_IMAGE:-rustfs/rc:latest}"

die() {
  printf 'rustfs-cors: %s\n' "$*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || die "docker is required"
[[ -n "$access_key" && -n "$secret_key" ]] ||
  die "set S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY (or RUSTFS_ACCESS_KEY/SECRET)"

# An endpoint on the docker host (localhost) is only reachable from the host
# network namespace; anything else goes out through the default bridge.
host_part="${endpoint#*://}"
host_part="${host_part%%/*}"
net_args=()
case "$host_part" in
  localhost | localhost:* | 127.* | 0.0.0.0:* | "[::1]" | "[::1]":*)
    net_args=(--network host)
    ;;
esac

# The inner script runs inside the container (alpine /bin/sh).
inner=$(
  cat <<'INNER'
set -eu
rc alias set remote "$RC_ENDPOINT" "$RUSTFS_ACCESS_KEY" "$RUSTFS_SECRET_KEY"
target="remote/$RC_BUCKET"
case "$RC_ACTION" in
  list)
    rc bucket cors list "$target"
    ;;
  remove)
    rc bucket cors remove --force "$target"
    ;;
  apply)
    rules=""
    set -f
    IFS=', '
    for origin in $RC_ORIGINS; do
      rules="$rules<AllowedOrigin>$origin</AllowedOrigin>"
    done
    unset IFS
    {
      printf '<CORSConfiguration><CORSRule>%s' "$rules"
      printf '<AllowedMethod>GET</AllowedMethod>'
      printf '<AllowedMethod>PUT</AllowedMethod>'
      printf '<AllowedMethod>POST</AllowedMethod>'
      printf '<AllowedMethod>HEAD</AllowedMethod>'
      printf '<AllowedMethod>DELETE</AllowedMethod>'
      printf '<AllowedHeader>*</AllowedHeader>'
      printf '<ExposeHeader>ETag</ExposeHeader>'
      printf '<MaxAgeSeconds>3600</MaxAgeSeconds>'
      printf '</CORSRule></CORSConfiguration>'
    } | rc bucket cors set "$target" -
    rc bucket cors list "$target"
    ;;
  *)
    echo "rustfs-cors: unknown action: $RC_ACTION" >&2
    exit 2
    ;;
esac
INNER
)

# Exported (not passed as flags) so the secret never shows up in `ps`.
export RUSTFS_ACCESS_KEY="$access_key"
export RUSTFS_SECRET_KEY="$secret_key"

printf 'rustfs-cors: %s on %s/%s\n' "$action" "$endpoint" "$bucket" >&2

docker run --rm --entrypoint /bin/sh "${net_args[@]}" \
  -e RC_ENDPOINT="$endpoint" \
  -e RC_BUCKET="$bucket" \
  -e RC_ORIGINS="$origins" \
  -e RC_ACTION="$action" \
  -e RUSTFS_ACCESS_KEY \
  -e RUSTFS_SECRET_KEY \
  "$image" -c "$inner"
