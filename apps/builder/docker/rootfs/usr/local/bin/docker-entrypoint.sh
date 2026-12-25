#!/bin/sh
set -eu

# Standalone output has no pnpm workspace; use /migrate-runner and /seed-runner (see Dockerfile).
# --enable-source-maps resolves production stack traces back to original TypeScript source.

# Build identity fallback for builds that do not pass APP_VERSION/APP_COMMIT
# (Coolify, plain `docker build`): the Dockerfile writes the git tag (or
# package.json version) to /app/build-version, and Coolify exports SOURCE_COMMIT.
if [ -z "${APP_VERSION:-}" ] && [ -f /app/build-version ]; then
  APP_VERSION="$(cat /app/build-version)"
  export APP_VERSION
fi
if [ -z "${APP_COMMIT:-}" ] && [ -n "${SOURCE_COMMIT:-}" ]; then
  APP_COMMIT="$(printf '%s' "$SOURCE_COMMIT" | cut -c1-7)"
  export APP_COMMIT
fi

run_migrate() {
  echo "Running database migrations..."
  NODE_OPTIONS="--no-node-snapshot --enable-source-maps" node /app/migrate-runner/scripts/run-migrations.mjs
}

run_seed() {
  echo "Running database seed..."
  SKIP_ENV_CHECK="${SKIP_ENV_CHECK:-true}" NODE_OPTIONS="--no-node-snapshot --enable-source-maps" node /app/seed-runner/seed.cjs
}

start_server() {
  # Backward-compatible env gating (no command passed): migrate/seed, then serve.
  if [ "${RUN_DB_MIGRATE:-}" = "true" ]; then run_migrate; fi
  if [ "${RUN_DB_SEED:-}" = "true" ]; then run_seed; fi
  NODE_OPTIONS="--no-node-snapshot --enable-source-maps" HOSTNAME="${HOSTNAME:-0.0.0.0}" PORT="${PORT:-3000}" \
    exec node apps/builder/server.js
}

case "${1:-}" in
  migrate)       run_migrate ;;            # one-shot, exits
  seed)          run_seed ;;               # one-shot, exits
  migrate-seed)  run_migrate; run_seed ;;  # one-shot, exits
  serve|"")      start_server ;;           # default: env-gated + server
  *)             exec "$@" ;;              # escape hatch (e.g. sh/debug)
esac
