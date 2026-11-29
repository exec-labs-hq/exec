#!/usr/bin/env bash
# Disposable fixture of systemd lifecycle and the runner's readiness response.
set -euo pipefail

installer=$(cd -- "$(dirname -- "$0")" && pwd)/install-linux-runner.sh
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME=$root/home
export PATH=$root/bin:$PATH
export FIXTURE_ROOT=$root
mkdir -p "$HOME" "$root/bin"
native_readlink=$(command -v readlink)
export NATIVE_READLINK=$native_readlink

cat > "$root/bin/systemctl" <<'MOCK'
#!/usr/bin/env bash
set -e
[[ "$1" == --user ]]
shift
case "$1" in
  restart)
    readlink -f "$HOME/.local/share/exec/current/bin/execd" > "$FIXTURE_ROOT/active"
    ;;
  show) echo 45678 ;;
  disable) rm -f "$FIXTURE_ROOT/active" ;;
  daemon-reload|enable) ;;
  *) exit 2 ;;
esac
printf '%s\n' "$*" >> "$FIXTURE_ROOT/service.log"
MOCK
cat > "$root/bin/readlink" <<'MOCK'
#!/usr/bin/env bash
set -e
if [[ "${*: -1}" == /proc/45678/exe ]]; then
    cat "$FIXTURE_ROOT/active"
else
    exec "$NATIVE_READLINK" "$@"
fi
MOCK
chmod 700 "$root/bin/"*

archive() {
    version=$1
    dir=$root/staged-$version
    mkdir -p "$dir/bin" "$dir/share/systemd"
    cat > "$dir/bin/execd" <<'MOCK'
#!/usr/bin/env bash
set -e
version=$(cat "$(dirname "$0")/version")
case "$1 $2" in
    "runner status") printf '{"version":"%s","execVersion":"%s","protocolVersion":123,"daemonListening":true}\n' "$version" "$version" ;;
    "ssh-stdio --data-root")
        if [[ -f "$FIXTURE_ROOT/fail-$version" ]]; then exit 1; fi
        printf '{"type":"exec_ssh_ready","execVersion":"%s","protocolVersion":123}\n' "$version" ;;
    *) exit 2 ;;
esac
MOCK
    chmod 700 "$dir/bin/execd"
    printf '%s\n' "$version" > "$dir/bin/version"
    printf 'execd unit %s\n' "$version" > "$dir/share/systemd/execd.service.template"
    printf '{"execVersion":"%s","protocolVersion":123}\n' "$version" > "$dir/manifest.json"
    tar -C "$dir" -czf "$root/$version.tar.gz" manifest.json bin share
}

install_version() {
    local version=$1
    local digest
    digest=$(sha256sum "$root/$version.tar.gz")
    bash "$installer" "$version" "${2:-${digest%% *}}" 123 "${version//./}-0123456789abcdef"         < "$root/$version.tar.gz"
}

for version in 1.0.0 2.0.0 3.0.0; do archive "$version"; done
install_version 1.0.0
test "$(readlink "$HOME/.local/share/exec/current")" = "$HOME/.local/share/exec/releases/1.0.0"
test "$(cat "$FIXTURE_ROOT/active")" = "$HOME/.local/share/exec/releases/1.0.0/bin/execd"
install_version 2.0.0
test "$(cat "$FIXTURE_ROOT/active")" = "$HOME/.local/share/exec/releases/2.0.0/bin/execd"
test "$(readlink "$HOME/.local/share/exec/previous")" = "$HOME/.local/share/exec/releases/1.0.0"
touch "$FIXTURE_ROOT/fail-3.0.0"
if install_version 3.0.0; then
    printf 'Expected failed readiness to trigger rollback\n' >&2
    exit 1
fi
test "$(cat "$FIXTURE_ROOT/active")" = "$HOME/.local/share/exec/releases/2.0.0/bin/execd"
grep -q 'execd unit 2.0.0' "$HOME/.config/systemd/user/execd.service"
test "$(grep -c '^restart execd.service$' "$FIXTURE_ROOT/service.log")" = 4
if install_version 3.0.0 "$(printf '%064d' 0)"; then
    printf 'Expected archive with mismatched checksum to be refused\n' >&2
    exit 1
fi
test -z "$(find "$HOME/.local/share/exec/releases" -name '*.staging-*')"
printf 'Installer fixture passed clean install, upgrade, rollback and checksum refusal\n'
