#!/usr/bin/env bash
set -euo pipefail

HOST_RAW_ARCH="$(uname -m)"
case "$HOST_RAW_ARCH" in
  arm64|aarch64) DEFAULT_ARCH="aarch64" ;;
  x86_64|amd64) DEFAULT_ARCH="x86_64" ;;
  *) DEFAULT_ARCH="aarch64" ;;
esac

SUBCOMMAND="${1:-}"
if [ -n "$SUBCOMMAND" ]; then shift; fi

ARCH="${EXEC_LIMA_ARCH:-$DEFAULT_ARCH}"
VM_NAME="${EXEC_LIMA_VM_NAME:-}"
CPUS="${EXEC_LIMA_CPUS:-4}"
MEMORY="${EXEC_LIMA_MEMORY:-4GiB}"
DISK="${EXEC_LIMA_DISK:-25GiB}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --arch) ARCH="${2:?--arch requires aarch64 or x86_64}"; shift 2 ;;
    --name) VM_NAME="${2:?--name requires a value}"; shift 2 ;;
    --cpus) CPUS="${2:?--cpus requires a count}"; shift 2 ;;
    --memory) MEMORY="${2:?--memory requires a size}"; shift 2 ;;
    --disk) DISK="${2:?--disk requires a size}"; shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done

case "$ARCH" in
  aarch64)
    IMAGE_URL="https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-arm64.img"
    IMAGE_ARCH="aarch64"
    ;;
  x86_64)
    IMAGE_URL="https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-amd64.img"
    IMAGE_ARCH="x86_64"
    ;;
  *)
    echo "Unsupported --arch '$ARCH' (expected aarch64 or x86_64)" >&2
    exit 2
    ;;
esac

if [ -z "$VM_NAME" ]; then
  VM_NAME="exec-ubuntu-2404-${ARCH}"
fi

require_limactl() {
  if ! command -v limactl >/dev/null 2>&1; then
    echo "limactl is required. Install Lima on macOS with 'brew install lima'." >&2
    exit 1
  fi
}

vm_exists() {
  limactl list -q 2>/dev/null | grep -Fxq "$VM_NAME"
}

cmd_up() {
  require_limactl
  local vm_type="qemu"
  if [ "$ARCH" = "$DEFAULT_ARCH" ] && [ "$(uname -s)" = "Darwin" ]; then
    vm_type="vz"
  fi
  if ! vm_exists; then
    local cfg
    cfg="$(mktemp "${TMPDIR:-/tmp}/exec-lima-${VM_NAME}.XXXXXX.yaml")"
    trap 'rm -f "$cfg"' RETURN
    cat > "$cfg" <<EOF
vmType: "${vm_type}"
arch: "${IMAGE_ARCH}"
cpus: ${CPUS}
memory: "${MEMORY}"
disk: "${DISK}"
images:
  - location: "${IMAGE_URL}"
    arch: "${IMAGE_ARCH}"
mounts: []
containerd:
  system: false
  user: false
EOF
    limactl create --name "$VM_NAME" --tty=false "$cfg"
  fi
  limactl start --tty=false "$VM_NAME"

  limactl shell "$VM_NAME" -- bash -ceu '
    export DEBIAN_FRONTEND=noninteractive
    sudo apt-get update -y
    sudo apt-get install -y --no-install-recommends \
      ca-certificates curl dbus-user-session ffmpeg fuse-overlayfs git jq \
      openssh-server podman procps ripgrep slirp4netns systemd-container \
      uidmap x11-utils xdotool xvfb
    if ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
      sudo apt-get install -y --no-install-recommends chromium-browser || sudo snap install chromium
    fi
    if ! grep -q "^$(id -un):" /etc/subuid; then
      sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$(id -un)"
    fi
    sudo loginctl enable-linger "$(id -un)"
    podman system migrate >/dev/null
    install -d -m 0700 "$HOME/.local/share/exec/releases" "$HOME/.local/share/exec/data" "$HOME/exec"
  '
  cmd_inspect
}

cmd_inspect() {
  require_limactl
  if ! vm_exists; then
    printf '{"name":"%s","status":"absent"}\n' "$VM_NAME"
    return 1
  fi
  local ssh_cfg="${LIMA_HOME:-$HOME/.lima}/$VM_NAME/ssh.config"
  local fp linger
  fp="$(limactl shell "$VM_NAME" -- ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null | awk '{print $2}' || true)"
  linger="$(limactl shell "$VM_NAME" -- sh -ceu 'loginctl show-user "$(id -un)" -p Linger --value' 2>/dev/null || echo no)"
  python3 - "$VM_NAME" "$ARCH" "$ssh_cfg" "$fp" "$linger" <<'PY'
import json, re, sys
name, arch, cfg_path, fp, linger = sys.argv[1:]
fields = {}
with open(cfg_path, "r", encoding="utf-8") as handle:
    for raw in handle:
        m = re.match(r"^\s*(Port|User|IdentityFile)\s+(.+?)\s*$", raw)
        if m and m.group(1) not in fields:
            fields[m.group(1)] = m.group(2).strip('"')
print(json.dumps({
    "name": name,
    "arch": arch,
    "status": "running",
    "host": "127.0.0.1",
    "port": int(fields.get("Port", "0")),
    "user": fields.get("User", ""),
    "keyPath": fields.get("IdentityFile", ""),
    "fingerprint": fp,
    "linger": linger == "yes",
}, indent=2))
PY
}

cmd_down() {
  require_limactl
  if vm_exists; then
    limactl delete --force "$VM_NAME"
  fi
}

case "$SUBCOMMAND" in
  up) cmd_up ;;
  inspect|status) cmd_inspect ;;
  ssh) require_limactl; exec limactl shell "$VM_NAME" -- "$@" ;;
  down) cmd_down ;;
  *)
    echo "Usage: $0 {up|inspect|status|ssh|down} [--arch aarch64|x86_64] [--name vm-name]" >&2
    exit 2
    ;;
esac
