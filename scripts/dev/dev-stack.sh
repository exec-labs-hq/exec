#!/usr/bin/env bash
# One-command local Exec stack.
#
# `make dev` runs one foreground supervisor. The API and desktop keep their
# process ownership boundaries, while Docker remains the owner of Postgres.
# The TypeScript hosts and exec-audiod remain children of the desktop process
# because their stdin/stdout are protocol pipes owned by the Rust desktop host.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT/.env"
API_DIR="$ROOT/services/api"
DESKTOP_DIR="$ROOT/apps/desktop"
BOUNDED=(node "$ROOT/scripts/dev/run-bounded.mjs")
MODE="${1:-dev}"

die() {
  echo "$*" >&2
  exit 1
}

require_command() {
  local command="$1"
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "$command is required." >&2
    exit 127
  fi
}

load_environment() {
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "Missing $ENV_FILE" >&2
    echo "Create it with: cp $ROOT/.env.example $ENV_FILE" >&2
    exit 1
  fi

  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  export EXEC_ENV_FILE="$ENV_FILE"

  # Resolve the versioned direct-pricing catalog relative to services/api for
  # local API processes.
  DIRECT_PRICING_FILE="${DIRECT_PRICING_FILE:-pricing.json}"
  if [[ "$DIRECT_PRICING_FILE" != /* ]]; then
    DIRECT_PRICING_FILE="$API_DIR/$DIRECT_PRICING_FILE"
  fi
  export DIRECT_PRICING_FILE

  local required=(DATABASE_URL CLERK_SECRET_KEY VITE_CLERK_PUBLISHABLE_KEY)
  if [[ "$(printf '%s' "${EXEC_OSS_MODE:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" =~ ^(1|true)$ ]]; then
    required=(DATABASE_URL)
  fi
  local missing=()
  local name
  for name in "${required[@]}"; do
    if [[ -z "${!name:-}" ]]; then
      missing+=("$name")
    fi
  done
  if (( ${#missing[@]} > 0 )); then
    die "Missing required root .env values: ${missing[*]}"
  fi
}

enable_development_diagnostics() {
  # Normal local development should surface safe lifecycle and request evidence.
  # Explicit environment settings always win, including quieter levels selected
  # for a targeted investigation.
  export EXEC_LOG_LEVEL="${EXEC_LOG_LEVEL:-debug}"
  export EXEC_DIAGNOSTIC_LEVEL="${EXEC_DIAGNOSTIC_LEVEL:-debug}"
}

api_ready_url() {
  printf 'http://127.0.0.1:%s/health' "${EXEC_API_PORT:-8080}"
}

api_is_ready() {
  curl --connect-timeout 1 --max-time 2 --fail --silent "$(api_ready_url)" >/dev/null 2>&1
}

assert_api_is_not_running() {
  local ready_url
  ready_url="$(api_ready_url)"
  if api_is_ready; then
    echo "[dev] another API is already responding at $ready_url" >&2
    echo "[dev] stop the previous process before running make dev (inspect with: lsof -nP -iTCP:${EXEC_API_PORT:-8080} -sTCP:LISTEN)" >&2
    exit 1
  fi
}

wait_for_api() {
  local api_pid="${1:-}"
  local ready_url
  ready_url="$(api_ready_url)"
  local _
  for _ in $(seq 1 80); do
    if [[ -n "$api_pid" ]] && ! kill -0 "$api_pid" 2>/dev/null; then
      wait "$api_pid" || true
      die "[dev] API exited before becoming ready"
    fi
    if api_is_ready; then
      if [[ -z "$api_pid" ]] || kill -0 "$api_pid" 2>/dev/null; then
        return 0
      fi
      wait "$api_pid" || true
      die "[dev] API exited while another process answered readiness"
    fi
    sleep 0.25
  done
  die "[dev] API readiness timed out at $ready_url"
}

postgres_health_status() {
  local container status
  container="$(cd "$API_DIR" && docker compose --env-file "$ENV_FILE" ps -q postgres 2>/dev/null || true)"
  if [[ -z "$container" ]]; then
    printf 'missing'
    return
  fi
  status="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)"
  printf '%s' "${status:-unknown}"
}

wait_for_postgres() {
  local attempt status
  echo "[dev] waiting for Postgres health"
  for attempt in $(seq 1 120); do
    status="$(postgres_health_status)"
    if [[ "$status" == "healthy" ]]; then
      echo "[dev] Postgres healthy"
      return
    fi
    if (( attempt == 1 || attempt % 10 == 0 )); then
      echo "[dev] Postgres is not ready yet (status: $status)"
    fi
    sleep 0.5
  done
  die "[dev] Postgres readiness timed out (last status: $status)"
}

run_preflight() {
  load_environment
  require_command docker
  if ! "${BOUNDED[@]}" --timeout-ms 5000 -- docker info >/dev/null 2>&1; then
    die "[dev] Docker daemon is not running"
  fi
  wait_for_postgres
}

run_migrations() {
  echo "[dev] applying API migrations"
  (
    cd "$API_DIR"
    "${BOUNDED[@]}" --timeout-ms 120000 -- go run ./cmd/migrate up
  )
}

run_api() {
  load_environment
  enable_development_diagnostics
  require_command go
  require_command node
  require_command curl

  run_migrations
  assert_api_is_not_running

  echo "[dev] starting API at $(api_ready_url)"
  cd "$API_DIR"
  exec go run ./cmd/api
}

run_desktop() {
  load_environment
  enable_development_diagnostics
  require_command node
  require_command curl

  echo "[dev] waiting for API at $(api_ready_url)"
  wait_for_api
  echo "[dev] API ready"
  cd "$DESKTOP_DIR"
  source "$ROOT/scripts/dev/dev-build.sh"
  lock_dev_build
  prepare_dev_build
  record_dev_build_process_group
  # Stage before Tauri starts its frontend timeout. The dev hook only needs
  # to start Vite once the native runtime is ready.
  echo "[dev] preparing desktop runtime"
  npm run prepare-execd-dev
  export EXEC_ENGINE_PATH="${EXEC_ENGINE_PATH:-$DESKTOP_DIR/src-tauri/resources/exec-harness/engine/target/release/exec-audiod}"
  echo "[dev] starting desktop"
  npm run tauri -- dev --config '{"build":{"beforeDevCommand":"npm run dev"}}'
}

API_BIN=""
API_PID=""
cleanup_smoke() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$API_PID" ]] && kill -0 "$API_PID" 2>/dev/null; then
    kill -TERM "$API_PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$API_PID" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$API_PID" 2>/dev/null; then
      kill -KILL "$API_PID" 2>/dev/null || true
    fi
    wait "$API_PID" 2>/dev/null || true
  fi
  [[ -z "$API_BIN" ]] || rm -f "$API_BIN"
  exit "$status"
}

run_smoke() {
  run_preflight
  enable_development_diagnostics
  require_command go
  require_command node
  require_command curl

  API_BIN="$(mktemp "${TMPDIR:-/tmp}/exec-api.XXXXXX")"
  trap cleanup_smoke EXIT INT TERM

  run_migrations
  echo "[dev] building API"
  (
    cd "$API_DIR"
    "${BOUNDED[@]}" --timeout-ms 180000 -- go build -o "$API_BIN" ./cmd/api
  )
  assert_api_is_not_running

  echo "[dev] starting API at $(api_ready_url)"
  "${BOUNDED[@]}" --timeout-ms 0 -- "$API_BIN" &
  API_PID=$!
  sleep 0.2
  if ! kill -0 "$API_PID" 2>/dev/null; then
    wait "$API_PID" || true
    die "[dev] API exited during startup"
  fi
  wait_for_api "$API_PID"
  echo "[dev] API ready"
  echo "[dev] stack smoke passed"
}

cleanup_foreground() {
  local exit_status=$?
  trap - EXIT INT TERM
  if [[ "${CLEAN_ON_EXIT:-0}" == "1" ]]; then
    if ! (source "$ROOT/scripts/dev/dev-build.sh"; clean_dev_build); then
      echo "[dev] could not clear the workspace Rust build" >&2
    fi
  fi
  exit "$exit_status"
}

run_foreground() {
  load_environment
  enable_development_diagnostics
  require_command node
  trap cleanup_foreground EXIT INT TERM
  node "$ROOT/scripts/dev/dev-supervisor.mjs" --api-port "${EXEC_API_PORT:-8080}"
}

case "$MODE" in
  dev)
    run_foreground
    ;;
  preflight)
    run_preflight
    ;;
  api)
    run_api
    ;;
  desktop)
    run_desktop
    ;;
  clean)
    source "$ROOT/scripts/dev/dev-build.sh"
    run_clean "${@:2}"
    ;;
  --smoke)
    run_smoke
    ;;
  *)
    echo "Unknown mode: $MODE" >&2
    exit 2
    ;;
esac
