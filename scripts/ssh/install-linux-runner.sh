#!/usr/bin/env bash
# Installs one signed-app runner archive from stdin under the current Linux user.
set -euo pipefail
umask 077

fail() { printf 'Runner install failed (%s).\n' "$1" >&2; exit 1; }
[[ $# == 4 ]] || fail arguments
version=$1
digest=$2
protocol=$3
transaction=$4
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][A-Za-z0-9.+-]+)?$ ]] || fail version
[[ $digest =~ ^[0-9a-f]{64}$ ]] || fail checksum
[[ $protocol =~ ^[0-9]{1,10}$ ]] || fail protocol
[[ $transaction =~ ^[a-f0-9-]{8,48}$ ]] || fail transaction

root=$HOME/.local/share/exec
data=$root/data
releases=$root/releases
unit=$HOME/.config/systemd/user/execd.service
final=$releases/$version
current=$root/current
legacy=$root/runner/current
previous=$root/previous

install -d -m 0700 -- "$releases" "$data" "$root/runner" "$HOME/exec" "$(dirname -- "$unit")"
exec 9> "$root/install.lock"
flock -w 10 9 || fail busy
stage=$(mktemp -d -- "$releases/$version.staging-$transaction.XXXXXX")
archive=$stage/runner.tar.gz
package=$stage/package
active=0
old_current=$(readlink -- "$current" || true)
old_legacy=$(readlink -- "$legacy" || true)

link() {
    local target=$1 name=$2
    if [[ -n $target ]]; then
        ln -s -- "$target" "$name.new-$transaction"
        mv -Tf -- "$name.new-$transaction" "$name"
    else
        rm -f -- "$name"
    fi
}

finish() {
    local status=$?
    trap - EXIT
    if (( status != 0 && active == 1 )); then
        set +e
        rm -f -- "$current.new-$transaction" "$legacy.new-$transaction" "$previous.new-$transaction"
        link "$old_current" "$current"
        link "$old_legacy" "$legacy"
        if [[ -e $stage/old.service ]]; then
            mv -Tf -- "$stage/old.service" "$unit"
        else
            rm -f -- "$unit"
        fi
        systemctl --user daemon-reload
        if [[ -n $old_current || -n $old_legacy ]]; then
            systemctl --user restart execd.service
        else
            systemctl --user disable --now execd.service
        fi
    fi
    rm -rf -- "$stage"
    rm -f -- "$unit.new-$transaction"
    exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The caller's bundle is independently verified. Refuse a truncated or changed transfer.
cat > "$archive"
printf '%s  %s\n' "$digest" "$archive" | sha256sum --check --status || fail checksum
mkdir -- "$package"
tar --extract --gzip --file "$archive" --directory "$package" --no-same-owner --no-same-permissions
[[ -f $package/manifest.json && -x $package/bin/execd && -f $package/share/systemd/execd.service.template ]] || fail layout

check_status() {
    local output
    output=$(timeout 4 "$1/bin/execd" runner status --data-root "$data") || return 1
    [[ $output == *"\"execVersion\":\"$version\""* && $output == *"\"protocolVersion\":$protocol,"* ]] || return 1
    [[ $2 == optional || $output == *'"daemonListening":true'* ]]
}

check_status "$package" optional || fail self_check
printf '%s\n' "$digest" > "$package/.archive-sha256"
if [[ -e $final || -L $final ]]; then
    [[ ! -L $final && -f $final/.archive-sha256 && $(cat "$final/.archive-sha256") == "$digest" ]] || fail version_already_installed
else
    mv -T -- "$package" "$final"
fi

if [[ -e $unit ]]; then cp -p -- "$unit" "$stage/old.service"; fi
active=1
link "$final" "$current"
link "$final" "$legacy"
install -m 0600 -- "$final/share/systemd/execd.service.template" "$unit.new-$transaction"
mv -Tf -- "$unit.new-$transaction" "$unit"
systemctl --user daemon-reload
systemctl --user enable execd.service
systemctl --user restart execd.service

live_ready() {
    local pid running banner
    pid=$(systemctl --user show execd.service --property=MainPID --value) || return 1
    [[ $pid =~ ^[1-9][0-9]*$ ]] || return 1
    running=$(readlink -f -- "/proc/$pid/exe") || return 1
    [[ $running == "$(readlink -f -- "$final/bin/execd")" ]] || return 1
    check_status "$final" required || return 1
    banner=$(timeout 4 "$final/bin/execd" ssh-stdio --data-root "$data" </dev/null) || return 1
    [[ $banner == *'"type":"exec_ssh_ready"'* && $banner == *"\"execVersion\":\"$version\""* &&
       ( $banner == *"\"protocolVersion\":$protocol,"* || $banner == *"\"protocolVersion\":$protocol}"* ) ]]
}

installed=0
for _ in {1..12}; do
    if live_ready; then installed=1; break; fi
    sleep 0.25
done
(( installed == 1 )) || fail readiness
if [[ -n $old_current && $old_current != "$final" ]]; then link "$old_current" "$previous"; fi
active=0
printf 'Runner %s is active.\n' "$version"
