#!/usr/bin/env bash
set -euo pipefail

# A private PostgreSQL 16 cluster for one command. No TCP listener, shared
# database, password, or Homebrew service is needed on the persistent runner.
if [ "$#" -eq 0 ]; then
  echo 'Usage: with-test-postgres.sh <command> [args...]' >&2
  exit 2
fi
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -x /usr/lib/postgresql/16/bin/initdb ]; then
  pg_bin=/usr/lib/postgresql/16/bin # Ubuntu runner images ship PostgreSQL 16 here
else
  pg_bin="$(brew --prefix postgresql@16)/bin"
fi
export PATH="$pg_bin:$PATH"
pg_root="$(mktemp -d /tmp/exec-ci-postgres.XXXXXX)"
chmod 700 "$pg_root"
child=""

cleanup() {
  local rc=$? attempt
  trap - EXIT
  trap '' INT TERM
  if [ -n "$child" ]; then
    # The command owns a process group, so cancellation reaches its children.
    kill -TERM -- "-$child" 2>/dev/null || true
    for ((attempt = 0; attempt < 20; attempt++)); do
      kill -0 -- "-$child" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL -- "-$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  if [ -f "$pg_root/data/postmaster.pid" ]; then
    if ! pg_ctl -s -D "$pg_root/data" -m immediate -w -t 5 stop; then
      echo "PostgreSQL could not stop; preserving $pg_root for diagnosis" >&2
      exit 1
    fi
  fi
  rm -rf "$pg_root"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! initdb -D "$pg_root/data" -U exec --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >"$pg_root/init.log" 2>&1; then
  cat "$pg_root/init.log" >&2
  exit 1
fi
if ! pg_ctl -D "$pg_root/data" -l "$pg_root/server.log" -o "-h '' -k $pg_root -c unix_socket_permissions=0700" -w -t 30 start; then
  cat "$pg_root/server.log" >&2
  exit 1
fi
createdb -h "$pg_root" -U exec exec_test
createdb -h "$pg_root" -U exec exec_migration_test
export DATABASE_URL="postgresql:///exec_test?host=$pg_root&user=exec&sslmode=disable"
export EXEC_TEST_DATABASE_URL="$DATABASE_URL"
export EXEC_TEST_MIGRATION_DATABASE_URL="postgresql:///exec_migration_test?host=$pg_root&user=exec&sslmode=disable"
run_command() {
  set +m # descendants stay in this command's process group
  (cd "$ROOT_DIR/services/api" && go run ./cmd/migrate up)
  "$@"
}
set -m
run_command "$@" &
child=$!
wait "$child"
