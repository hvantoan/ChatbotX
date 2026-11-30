#!/usr/bin/env bash
# dev-up.sh — bring the whole local stack up after changing code:
#   1. docker compose infra (postgres, redis, rustfs, mailhog)
#   2. apps/builder/.env local overrides (local DB, http URLs)
#   3. pending database migrations onto the local DB
#   4. `turbo dev` for every app (worker, builder, gateways)
#   5. wait for the builder, then verify the demo login end-to-end
#
# Usage:
#   ./scripts/dev-up.sh            # start everything, tail the log path
#   ./scripts/dev-up.sh --install  # pnpm install first (after pulling code)
#   ./scripts/dev-up.sh --stop     # stop the dev processes it started
#
# Demo login (seeded): demo@example.com / Demo@1234 → http://localhost:3123
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Docker Desktop on Windows installs the CLI outside the Git Bash PATH.
DOCKER_BIN_DIR='/c/Program Files/Docker/Docker/resources/bin'
if ! command -v docker >/dev/null 2>&1 && [[ -d "$DOCKER_BIN_DIR" ]]; then
  PATH="$DOCKER_BIN_DIR:$PATH"
  export PATH
fi

case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW* | MSYS* | CYGWIN*) ON_WINDOWS=1 ;;
  *) ON_WINDOWS=0 ;;
 esac

DB_NAME="${POSTGRES_DB:-chatbotx}"
DB_USER="${POSTGRES_USER:-chatbotx}"
DB_PASSWORD="${POSTGRES_PASSWORD:-secretkey}"
# Filled in from the compose port mapping in step 1 — the published host port is
# not a constant (compose maps 5432 today; older checkouts mapped 25432).
LOCAL_DB=''
DB_PORT=''
BUILDER_PORT=3123
LOG=/tmp/inboxos-dev.log
PIDFILE=/tmp/inboxos-dev.pid

DEMO_EMAIL=demo@example.com
DEMO_PASSWORD='Demo@1234'

log() { printf '\033[1;36m[dev-up]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[dev-up] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# Portable "is something accepting TCP on this local port" (used instead of nc,
# which is not always installed).
tcp_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

stop_dev() {
  local pid=""
  [[ -f "$PIDFILE" ]] && pid=$(cat "$PIDFILE" 2>/dev/null || true)

  if [[ "$ON_WINDOWS" == 1 ]]; then
    # The pidfile records an MSYS pid, which is not a Windows pid; resolve the
    # Windows pid that owns the tree now (it changes when bash execs into node).
    local winpid
    if [[ -n "$pid" ]]; then
      winpid=$(ps -p "$pid" 2>/dev/null | awk 'NR==2 {print $4}' || true)
      if [[ -n "${winpid:-}" ]]; then
        log "stopping turbo dev (msys pid $pid, winpid $winpid)"
        taskkill //F //T //PID "$winpid" >/dev/null 2>&1 || true
      fi
      kill -KILL "$pid" 2>/dev/null || true
    fi
  elif [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    local pgid=""
    pgid=$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ' || true)
    if [[ -n "$pgid" ]]; then
      log "stopping turbo dev (pid $pid, pgid $pgid)"
      kill -TERM -- "-$pgid" 2>/dev/null || true
      sleep 2
      kill -KILL -- "-$pgid" 2>/dev/null || true
    fi
  fi

  # Scrape up the stragglers turbo spawned — scoped to this checkout so other
  # projects' tsx/next/turbo processes survive. Git Bash ships no pkill, so on
  # Windows match the checkout path in the command line instead.
  if [[ "$ON_WINDOWS" == 1 ]]; then
    local root_win
    root_win=$(cygpath -w "$ROOT")
    powershell -NoProfile -Command \
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -like '*${root_win}*' -and \$_.CommandLine -match 'turbo|next dev|tsx --watch' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" \
      >/dev/null 2>&1 || true
  else
    local root_re
    root_re=$(printf '%s' "$ROOT" | sed 's/[][\.*^$()+?{}|]/\\&/g')
    if command -v pkill >/dev/null 2>&1; then
      pkill -f "$root_re.*turbo.*dev" 2>/dev/null || true
      pkill -f "$root_re.*next dev" 2>/dev/null || true
      pkill -f "$root_re.*tsx --watch" 2>/dev/null || true
    fi
  fi
  rm -f "$PIDFILE"
}

if [[ "${1:-}" == "--stop" ]]; then
  stop_dev
  log "stopped. docker infra left running (docker compose stop to halt it too)."
  exit 0
fi

# ── 1. infra ────────────────────────────────────────────────────────────────
command -v docker >/dev/null 2>&1 || die "docker CLI not found — install Docker Desktop or put docker on PATH"
log "docker compose up (postgres redis filesystem mailhog)…"
docker compose up -d postgres redis filesystem mailhog >/dev/null
log "waiting for postgres…"
for i in $(seq 1 30); do
  docker compose exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1 && break
  [[ $i == 30 ]] && die "postgres did not become ready"
  sleep 1
done

# Read the published host port from compose instead of assuming one.
DB_PORT=$(docker compose port postgres 5432 2>/dev/null | head -1 | sed 's/.*://' || true)
[[ -n "$DB_PORT" ]] || die "cannot resolve the postgres host port (docker compose port postgres 5432)"
LOCAL_DB="postgresql://${DB_USER}:${DB_PASSWORD}@localhost:${DB_PORT}/${DB_NAME}?schema=public"
log "local db → localhost:${DB_PORT}/${DB_NAME} (user ${DB_USER})"

# ── 2. env overrides ────────────────────────────────────────────────────────
# Root .env feeds worker / realtime / javascript-executor (each runs
# `dotenv -e ../../.env`); apps/builder/.env is gitignored and loaded first by
# the builder dev script, so local builder values live there.
# Append-if-missing per key — never clobber vars the user added.
ensure_env_in() {
  local file="$1" key="$2" value="$3"
  touch "$file"
  grep -q "^${key}=" "$file" || { log "adding ${key} to ${file}"; echo "${key}=${value}" >>"$file"; }
}
ensure_env() { ensure_env_in apps/builder/.env "$1" "$2"; }

ensure_env DATABASE_URL            "$LOCAL_DB"
ensure_env FORCE_PUBLIC_HTTPS      false
ensure_env NEXT_PUBLIC_BUILDER_URL "http://localhost:$BUILDER_PORT"
ensure_env BETTER_AUTH_URL         "http://localhost:$BUILDER_PORT"

# Root .env belongs to the developer (scripts/stack-up.sh reads it to generate the
# container stack), so this script never writes to it. Keys it is missing but
# .env.example documents are exported for this run only: the apps load their env
# with dotenv, which does not override vars already in the environment, so your
# values still win and nothing lands on disk.
export_missing_env_from_example() {
  local line key value exported=""
  [[ -f .env.example ]] || return 0
  while IFS= read -r line; do
    line=${line%$'\r'}
    case "$line" in '' | \#*) continue ;; esac
    [[ "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    if ! grep -q "^${key}=" .env 2>/dev/null && [[ -z "${!key:-}" ]]; then
      export "${key}=${value}"
      exported="${exported} ${key}"
    fi
  done <.env.example
  [[ -z "$exported" ]] || log "exported for this run only (nothing written to .env):${exported}"
}
export_missing_env_from_example
# The database is the one value the script does control: the local compose port.
if ! grep -q '^DATABASE_URL=' .env 2>/dev/null; then
  export DATABASE_URL="$LOCAL_DB"
  log "exported DATABASE_URL for this run only (nothing written to .env)"
fi

# worker and realtime inherit root .env verbatim — say so loudly if it is not local.
if root_db=$(grep -m1 '^DATABASE_URL=' .env 2>/dev/null); then
  case "$root_db" in
    *@localhost[:/]* | *@127.0.0.1[:/]*) : ;;
    *) log "WARNING: root .env DATABASE_URL is not localhost — worker/realtime will use that database" ;;
  esac
fi

# A stale DATABASE_URL (a port from an older compose mapping) boots an app into
# connection-refused; repair it when its local port is not accepting connections.
repair_db_port() {
  local file="$1" current_db current_port
  current_db=$(grep -m1 '^DATABASE_URL=' "$file" 2>/dev/null || true)
  [[ -n "$current_db" ]] || return 0
  current_db=${current_db#DATABASE_URL=}
  current_db=${current_db%\"}
  current_db=${current_db#\"}
  case "$current_db" in
    *@localhost[:/]* | *@127.0.0.1[:/]*) : ;;
    *) return 0 ;; # not a local database — not ours to rewrite
  esac
  current_port=$(printf '%s' "$current_db" | sed -n 's#.*@[^/:]*:\([0-9]\{2,5\}\)/.*#\1#p')
  [[ -n "$current_port" ]] || return 0
  tcp_open "$current_port" && return 0
  log "DATABASE_URL in ${file} points at closed port ${current_port} — rewriting to :${DB_PORT} (backup: /tmp/inboxos-dev-builder-env.bak)"
  cp "$file" /tmp/inboxos-dev-builder-env.bak
  { grep -v '^DATABASE_URL=' "$file" || true; } >"${file}.dev-up.tmp"
  printf 'DATABASE_URL=%s\n' "$LOCAL_DB" >>"${file}.dev-up.tmp"
  mv "${file}.dev-up.tmp" "$file"
}
repair_db_port apps/builder/.env

# ── 3. optional install ─────────────────────────────────────────────────────
if [[ "${1:-}" == "--install" ]]; then
  log "pnpm install…"
  pnpm install
fi

# ── 4. migrations onto the LOCAL db ─────────────────────────────────────────
log "applying pending migrations to local db…"
DATABASE_URL="$LOCAL_DB" pnpm --filter @inboxos.io/database db:migrate 2>&1 | tail -3

# ── 5. start turbo dev ──────────────────────────────────────────────────────
stop_dev # clean any previous run (also frees port 3123)
if tcp_open "$BUILDER_PORT"; then
  log "WARNING: something is still listening on :$BUILDER_PORT — the builder will be shadowed by it"
fi
log "starting turbo dev → $LOG"
# turbo runs tasks in strict env mode by default, so a variable that is only in this
# process (not in a .env file) would never reach the apps. Loose mode passes the whole
# environment through, which is what makes the exported keys above usable.
DEV_CMD="exec pnpm exec turbo dev --env-mode=loose"
# setsid gives the dev tree its own process group (Linux/macOS). Git Bash has no
# setsid; the pid it writes is still watchable with `kill -0` after `exec`.
if command -v setsid >/dev/null 2>&1; then
  setsid bash -c "echo \$\$ >'$PIDFILE'; $DEV_CMD" </dev/null >"$LOG" 2>&1 &
else
  bash -c "echo \$\$ >'$PIDFILE'; $DEV_CMD" </dev/null >"$LOG" 2>&1 &
fi

log "waiting for builder on :$BUILDER_PORT (first compile can take a minute)…"
for i in $(seq 1 180); do
    # pidfile may not be written yet on the first iterations
    if [[ -f "$PIDFILE" ]] && ! kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      tail -20 "$LOG" >&2
      die "turbo dev exited — see $LOG"
    fi
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$BUILDER_PORT/auth/sign-in" 2>/dev/null || true)
  [[ "$code" == 200 ]] && break
  [[ $i == 180 ]] && { tail -20 "$LOG" >&2; die "builder never came up — see $LOG"; }
  sleep 1
done
log "builder is up: http://localhost:$BUILDER_PORT"

# ── 6. login smoke test ─────────────────────────────────────────────────────
log "verifying demo login…"
resp=$(curl -s -m 60 -X POST "http://localhost:$BUILDER_PORT/api/auth/sign-in/email" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$DEMO_EMAIL\",\"password\":\"$DEMO_PASSWORD\"}" \
  -c /tmp/dev-up-cookies.txt)
if grep -q '"token"' <<<"$resp"; then
  log "✅ login OK — session issued for $DEMO_EMAIL"
else
  log "⚠ login check failed: $resp (stack is up; run 'pnpm --filter @inboxos.io/database db:seed' to create the demo user)"
fi

cat <<EOF

  ┌─ stack ready ───────────────────────────────────────────┐
  │  builder   http://localhost:$BUILDER_PORT                     │
  │  login     $DEMO_EMAIL / $DEMO_PASSWORD              │
  │  logs      tail -f $LOG                        │
  │  mailhog   http://localhost:8025                       │
  │  stop      ./scripts/dev-up.sh --stop                  │
  └──────────────────────────────────────────────────────────┘
EOF
