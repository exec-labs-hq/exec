#!/usr/bin/env bash
# One-command local Exec stack: env -> migrate -> API readiness -> Tauri.
# The API is a child owned by this script and is always stopped on exit.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"
API_DIR="$ROOT/services/api"
DESKTOP_DIR="$ROOT/apps/desktop"
BOUNDED=(node "$ROOT/scripts/run-bounded.mjs")
MODE="${1:-dev}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE" >&2
  echo "Create it with: cp $ROOT/.env.example $ENV_FILE" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

# The API binary is launched from the repo root by this script. Resolve the
# versioned direct-pricing catalog relative to services/api for local runs.
DIRECT_PRICING_FILE="${DIRECT_PRICING_FILE:-pricing.json}"
if [[ "$DIRECT_PRICING_FILE" != /* ]]; then
  DIRECT_PRICING_FILE="$API_DIR/$DIRECT_PRICING_FILE"
fi
export DIRECT_PRICING_FILE

required=(DATABASE_URL EXEC_PUBLIC_URL EXEC_APP_AUTH_CALLBACK_URL GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET GOOGLE_REDIRECT_URL EXEC_AUTH_JWT_SECRET EXEC_AUTH_COOKIE_HASH_KEY EXEC_AUTH_COOKIE_BLOCK_KEY)
missing=()
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then missing+=("$name"); fi
done
if (( ${#missing[@]} > 0 )); then
  echo "Missing required root .env values: ${missing[*]}" >&2
  exit 1
fi

# `tauri dev` runs a raw executable on macOS, not an installed .app bundle, so
# LaunchServices cannot dispatch the production exec:// callback to it. The dev
# stack uses a native loopback receiver instead; release deployments retain the
# EXEC_APP_AUTH_CALLBACK_URL value from the environment.
export EXEC_APP_AUTH_CALLBACK_URL="http://127.0.0.1:47821/auth/complete"

command -v go >/dev/null || { echo "Go is required." >&2; exit 127; }
command -v node >/dev/null || { echo "Node.js is required." >&2; exit 127; }
command -v curl >/dev/null || { echo "curl is required." >&2; exit 127; }

API_BIN="$(mktemp "${TMPDIR:-/tmp}/exec-api.XXXXXX")"
API_PID=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$API_PID" ]] && kill -0 "$API_PID" 2>/dev/null; then
    kill -TERM "$API_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$API_PID" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$API_PID" 2>/dev/null; then kill -KILL "$API_PID" 2>/dev/null || true; fi
    wait "$API_PID" 2>/dev/null || true
  fi
  rm -f "$API_BIN"
  exit "$status"
}
trap cleanup EXIT INT TERM

echo "[dev] applying API migrations"
(cd "$API_DIR" && "${BOUNDED[@]}" --timeout-ms 120000 -- go run ./cmd/migrate up)

echo "[dev] building API"
(cd "$API_DIR" && "${BOUNDED[@]}" --timeout-ms 180000 -- go build -o "$API_BIN" ./cmd/api)

READY_URL="${EXEC_PUBLIC_URL%/}/health"
if curl --connect-timeout 1 --max-time 2 --fail --silent "$READY_URL" >/dev/null 2>&1; then
  echo "[dev] another API is already responding at $EXEC_PUBLIC_URL" >&2
  echo "[dev] stop the previous process before running make dev (inspect with: lsof -nP -iTCP:8080 -sTCP:LISTEN)" >&2
  exit 1
fi

echo "[dev] starting API at $EXEC_PUBLIC_URL"
"${BOUNDED[@]}" --timeout-ms 0 -- "$API_BIN" &
API_PID=$!
# Catch immediate bind/config failures before a stale listener can satisfy the
# HTTP readiness probe.
sleep 0.2
if ! kill -0 "$API_PID" 2>/dev/null; then
  wait "$API_PID" || true
  echo "[dev] API exited during startup" >&2
  exit 1
fi

ready=false
for _ in $(seq 1 80); do
  if ! kill -0 "$API_PID" 2>/dev/null; then
    wait "$API_PID" || true
    echo "[dev] API exited before becoming ready" >&2
    exit 1
  fi
  if curl --connect-timeout 1 --max-time 2 --fail --silent --show-error "$READY_URL" >/dev/null 2>&1; then
    # Confirm the response came from the child we just launched, not a process
    # that won the port after our preflight check.
    if kill -0 "$API_PID" 2>/dev/null; then
      ready=true
      break
    fi
    wait "$API_PID" || true
    echo "[dev] API exited while another process answered readiness" >&2
    exit 1
  fi
  sleep 0.25
done
if [[ "$ready" != true ]]; then
  echo "[dev] API readiness timed out at $READY_URL" >&2
  exit 1
fi
echo "[dev] API ready"

if [[ "$MODE" == "--smoke" ]]; then
  echo "[dev] stack smoke passed"
  exit 0
fi
if [[ "$MODE" != "dev" ]]; then
  echo "Unknown mode: $MODE" >&2
  exit 2
fi

echo "[dev] starting desktop (Ctrl-C stops desktop and API)"
cd "$DESKTOP_DIR"
npm run tauri dev
