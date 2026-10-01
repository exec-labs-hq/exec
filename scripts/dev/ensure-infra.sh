#!/usr/bin/env bash
# Ensure Docker daemon responsiveness and start local Postgres infrastructure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API_DIR="$ROOT/services/api"
ENV_FILE="$ROOT/.env"
BOUNDED=(node "$ROOT/scripts/dev/run-bounded.mjs")
MODE="${1:-start}"

COMPOSE_ARGS=()
if [[ -f "$ENV_FILE" ]]; then
  COMPOSE_ARGS=(--env-file "$ENV_FILE")
fi

die() {
  echo "$*" >&2
  exit 1
}

require_command() {
  local command="$1"
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "$command is required for local infra." >&2
    exit 127
  fi
}

probe_docker_daemon() {
  local timeout_ms="${1:-3000}"
  "${BOUNDED[@]}" --timeout-ms "$timeout_ms" -- docker info >/dev/null 2>&1
}

is_macos_docker_app_available() {
  [[ "$(uname -s)" == "Darwin" ]] && [[ -d "/Applications/Docker.app" ]]
}

recover_macos_docker_desktop() {
  echo "[infra] Docker daemon is unresponsive; recovering Docker Desktop..." >&2

  # Terminate any wedged host-side Docker processes (e.g., zombie com.docker.backend with no VM)
  local wedged_pids
  wedged_pids="$(pgrep -f "/Applications/Docker.app" 2>/dev/null || true)"
  if [[ -n "$wedged_pids" ]]; then
    echo "[infra] Cleaning up wedged Docker Desktop processes: $wedged_pids" >&2
    # shellcheck disable=SC2086
    kill $wedged_pids 2>/dev/null || true
    sleep 1
    local remaining
    remaining="$(pgrep -f "/Applications/Docker.app" 2>/dev/null || true)"
    if [[ -n "$remaining" ]]; then
      # shellcheck disable=SC2086
      kill -9 $remaining 2>/dev/null || true
    fi
  fi

  echo "[infra] Launching Docker Desktop..." >&2
  open -g -a Docker 2>/dev/null || open -a Docker

  echo "[infra] Waiting for Docker daemon to become responsive..." >&2
  local attempt
  for attempt in $(seq 1 45); do
    if probe_docker_daemon 2000; then
      echo "[infra] Docker daemon is responsive." >&2
      return 0
    fi
    sleep 1
  done

  die "[infra] Timed out waiting for Docker Desktop to start. Please check Docker Desktop in your macOS menu bar."
}

ensure_docker_ready() {
  require_command docker

  if probe_docker_daemon 3000; then
    return 0
  fi

  if is_macos_docker_app_available; then
    recover_macos_docker_desktop
    return 0
  fi

  echo "[infra] Docker daemon is not running or unresponsive." >&2
  echo "[infra] Start Docker, then run: make infra" >&2
  exit 1
}

postgres_container_id() {
  local direct_id
  direct_id="$(docker inspect --format '{{.Id}}' exec-api-postgres 2>/dev/null || true)"
  if [[ -n "$direct_id" ]]; then
    printf '%s' "$direct_id"
    return 0
  fi
  (
    cd "$API_DIR"
    docker compose "${COMPOSE_ARGS[@]}" ps -q postgres 2>/dev/null || true
  )
}

postgres_health() {
  local cid="$1"
  docker inspect --format '{{.State.Health.Status}}' "$cid" 2>/dev/null || true
}

wait_for_postgres_health() {
  local max_attempts="${1:-60}"
  local attempt cid status

  for attempt in $(seq 1 "$max_attempts"); do
    cid="$(postgres_container_id)"
    if [[ -n "$cid" ]]; then
      status="$(postgres_health "$cid")"
      if [[ "$status" == "healthy" ]]; then
        echo "[infra] Postgres container is healthy and ready."
        return 0
      fi
    fi
    sleep 0.5
  done

  die "[infra] Postgres container failed to become healthy (status: ${status:-unknown})."
}

check_only() {
  require_command docker

  if ! probe_docker_daemon 3000; then
    echo "Docker daemon is not running." >&2
    echo "Start Docker, then run: make infra" >&2
    exit 1
  fi

  local cid status
  cid="$(postgres_container_id)"
  if [[ -z "$cid" ]]; then
    echo "Local pgvector Postgres is not running." >&2
    echo "Run: make infra" >&2
    exit 1
  fi

  status="$(postgres_health "$cid")"
  if [[ "$status" != "healthy" ]]; then
    echo "Local pgvector Postgres is not healthy (status: ${status:-unknown})." >&2
    echo "Run: make infra" >&2
    exit 1
  fi
}

start_infra() {
  ensure_docker_ready

  local cid status
  cid="$(postgres_container_id)"
  if [[ -n "$cid" ]]; then
    status="$(postgres_health "$cid")"
    if [[ "$status" == "healthy" ]]; then
      echo "[infra] Postgres container is already running and healthy."
      return 0
    fi
  fi

  echo "[infra] Starting local Postgres container..."
  (
    cd "$API_DIR"
    "${BOUNDED[@]}" --timeout-ms 60000 -- docker compose "${COMPOSE_ARGS[@]}" up -d postgres
  )

  wait_for_postgres_health 60
}

case "$MODE" in
  --check-only)
    check_only
    ;;
  start|*)
    start_infra
    ;;
esac
