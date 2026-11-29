#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
STATE_DIR="${EXEC_SSH_FIXTURE_DIR:-/tmp/exec-ssh-fixture}"
IMAGE_TAG="${EXEC_SSH_FIXTURE_IMAGE:-exec-sshd-fixture:ubuntu-24.04}"
FIXTURE_LABEL="exec.fixture=sshd"
CONTAINER_A="exec-sshd-a"
CONTAINER_B="exec-sshd-b"
SSH_USER="execuser"
MARKER_FILE="$STATE_DIR/.exec-ssh-fixture"
SUMMARY_FILE="$STATE_DIR/summary.json"
KEY_PATH="$STATE_DIR/id_ed25519"
KNOWN_HOSTS="$STATE_DIR/known_hosts"

assert_state_outside_repo() {
  python3 - "$REPO_ROOT" "$STATE_DIR" <<'PY'
import os, sys
repo = os.path.realpath(sys.argv[1])
state = os.path.realpath(sys.argv[2])
if state == repo or state.startswith(repo + os.sep):
    sys.stderr.write(f"Refusing state directory inside git repository: {state}\n")
    sys.exit(1)
PY
}

select_free_port() {
  python3 - "$1" "${2:-0}" <<'PY'
import socket, sys
preferred, avoid = int(sys.argv[1]), int(sys.argv[2])
def free(port):
    if port <= 0 or port == avoid:
        return False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return False
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False
if free(preferred):
    print(preferred)
else:
    while True:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        if port != avoid:
            print(port)
            break
PY
}

remove_fixture_container() {
  docker container inspect "$1" >/dev/null 2>&1 || return 0
  local label
  label="$(docker inspect -f '{{ index .Config.Labels "exec.fixture" }}' "$1" 2>/dev/null || true)"
  if [ "$label" != "sshd" ]; then
    echo "Refusing to remove non-fixture container: $1" >&2
    exit 1
  fi
  docker rm -f "$1" >/dev/null
}

wait_for_host_key() {
  for _ in $(seq 1 40); do
    docker exec "$1" test -s /etc/ssh/ssh_host_ed25519_key.pub >/dev/null 2>&1 && return 0
    sleep 0.25
  done
  echo "Timed out waiting for host key in $1" >&2
  exit 1
}

verify_ssh_ready() {
  for _ in $(seq 1 40); do
    if ssh -q -o BatchMode=yes -o ConnectTimeout=2 -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$KNOWN_HOSTS" -o IdentityFile="$KEY_PATH" -o IdentitiesOnly=yes \
      -p "$1" "${SSH_USER}@127.0.0.1" true >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "Timed out waiting for SSH login on 127.0.0.1:$1" >&2
  exit 1
}

cmd_up() {
  assert_state_outside_repo
  if [ -d "$STATE_DIR" ] && [ ! -f "$MARKER_FILE" ] && [ -n "$(ls -A "$STATE_DIR" 2>/dev/null || true)" ]; then
    echo "Refusing non-empty state directory without fixture marker: $STATE_DIR" >&2
    exit 1
  fi
  install -d -m 0700 "$STATE_DIR"
  chmod 0700 "$STATE_DIR"
  printf 'exec-ssh-fixture\n' > "$MARKER_FILE"
  chmod 0600 "$MARKER_FILE"

  remove_fixture_container "$CONTAINER_A"
  remove_fixture_container "$CONTAINER_B"

  if [ ! -f "$KEY_PATH" ]; then
    ssh-keygen -q -t ed25519 -N "" -C "exec-ssh-fixture" -f "$KEY_PATH"
  fi
  chmod 0600 "$KEY_PATH"
  chmod 0644 "${KEY_PATH}.pub"
  local pub_key
  pub_key="$(cat "${KEY_PATH}.pub")"

  docker build -q --label "$FIXTURE_LABEL" -t "$IMAGE_TAG" -f "$SCRIPT_DIR/Dockerfile.sshd-fixture" "$SCRIPT_DIR" >/dev/null

  local port_a port_b
  port_a="$(select_free_port "${PORT_A:-2222}" 0)"
  port_b="$(select_free_port "${PORT_B:-2223}" "$port_a")"

  docker run -d --name "$CONTAINER_A" --hostname "$CONTAINER_A" --label "$FIXTURE_LABEL" \
    -e "EXEC_AUTHORIZED_KEY=$pub_key" -p "127.0.0.1:${port_a}:22" "$IMAGE_TAG" >/dev/null
  docker run -d --name "$CONTAINER_B" --hostname "$CONTAINER_B" --label "$FIXTURE_LABEL" \
    -e "EXEC_AUTHORIZED_KEY=$pub_key" -p "127.0.0.1:${port_b}:22" "$IMAGE_TAG" >/dev/null

  wait_for_host_key "$CONTAINER_A"
  wait_for_host_key "$CONTAINER_B"

  local pub_a pub_b fp_a fp_b
  pub_a="$(docker exec "$CONTAINER_A" awk '{print $1 " " $2}' /etc/ssh/ssh_host_ed25519_key.pub)"
  pub_b="$(docker exec "$CONTAINER_B" awk '{print $1 " " $2}' /etc/ssh/ssh_host_ed25519_key.pub)"
  fp_a="$(docker exec "$CONTAINER_A" ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')"
  fp_b="$(docker exec "$CONTAINER_B" ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')"

  printf '[127.0.0.1]:%s %s\n[127.0.0.1]:%s %s\n' "$port_a" "$pub_a" "$port_b" "$pub_b" > "$KNOWN_HOSTS"
  chmod 0600 "$KNOWN_HOSTS"

  verify_ssh_ready "$port_a"
  verify_ssh_ready "$port_b"

  python3 - "$port_a" "$fp_a" "$port_b" "$fp_b" "$SSH_USER" "$KEY_PATH" "$KNOWN_HOSTS" "$SUMMARY_FILE" <<'PY'
import json, os, sys
port_a, fp_a, port_b, fp_b, user, key_path, known_hosts, out_path = sys.argv[1:]
summary = {
    "hostA": {"host": "127.0.0.1", "port": int(port_a), "user": user, "keyPath": key_path, "fingerprint": fp_a, "knownHosts": known_hosts},
    "hostB": {"host": "127.0.0.1", "port": int(port_b), "user": user, "keyPath": key_path, "fingerprint": fp_b, "knownHosts": known_hosts},
}
encoded = json.dumps(summary, indent=2) + "\n"
fd = os.open(out_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    handle.write(encoded)
sys.stdout.write(encoded)
PY
}

cmd_status() {
  local running_a running_b
  running_a="$(docker inspect -f '{{.State.Running}}' "$CONTAINER_A" 2>/dev/null || echo false)"
  running_b="$(docker inspect -f '{{.State.Running}}' "$CONTAINER_B" 2>/dev/null || echo false)"
  if [ "$running_a" = "true" ] && [ "$running_b" = "true" ] && [ -f "$SUMMARY_FILE" ]; then
    cat "$SUMMARY_FILE"
    return 0
  fi
  printf '{"running":false}\n'
  return 1
}

cmd_env() {
  if [ ! -f "$SUMMARY_FILE" ]; then
    echo "Fixture summary not found at $SUMMARY_FILE; run '$0 up' first." >&2
    exit 1
  fi
  python3 - "$STATE_DIR" "$SUMMARY_FILE" <<'PY'
import json, shlex, sys
state_dir, summary_file = sys.argv[1], sys.argv[2]
with open(summary_file, "r", encoding="utf-8") as handle:
    data = json.load(handle)
pairs = [
    ("EXEC_SSH_FIXTURE_DIR", state_dir),
    ("EXEC_SSH_KEY_PATH", data["hostA"]["keyPath"]),
    ("EXEC_SSH_KNOWN_HOSTS", data["hostA"]["knownHosts"]),
    ("EXEC_SSH_HOST_A_PORT", str(data["hostA"]["port"])),
    ("EXEC_SSH_HOST_A_USER", data["hostA"]["user"]),
    ("EXEC_SSH_HOST_A_FINGERPRINT", data["hostA"]["fingerprint"]),
    ("EXEC_SSH_HOST_B_PORT", str(data["hostB"]["port"])),
    ("EXEC_SSH_HOST_B_USER", data["hostB"]["user"]),
    ("EXEC_SSH_HOST_B_FINGERPRINT", data["hostB"]["fingerprint"]),
]
for key, val in pairs:
    print(f"export {key}={shlex.quote(val)}")
PY
}

cmd_down() {
  assert_state_outside_repo
  local ids volumes
  ids="$(docker ps -aq --filter "label=$FIXTURE_LABEL" || true)"
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    docker rm -f $ids >/dev/null
  fi
  volumes="$(docker volume ls -q --filter "label=$FIXTURE_LABEL" || true)"
  if [ -n "$volumes" ]; then
    # shellcheck disable=SC2086
    docker volume rm -f $volumes >/dev/null
  fi
  if [ -f "$MARKER_FILE" ]; then
    rm -rf "$STATE_DIR"
  fi
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  status) cmd_status ;;
  env) cmd_env ;;
  *)
    echo "Usage: $0 {up|down|status|env}" >&2
    exit 2
    ;;
esac
