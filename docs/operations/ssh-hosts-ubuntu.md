# Ubuntu 24.04 SSH Hosts

This guide covers preparing, enrolling, operating, backing up, and retiring a user-managed Ubuntu 24.04 LTS SSH host for Exec.

## 1. Ubuntu 24.04 LTS Prerequisites

Provision a dedicated non-root Linux account (for example `execrunner`) on Ubuntu 24.04 LTS (`x86_64` or `aarch64`) with cgroup v2 enabled (the Ubuntu 24.04 default). Install the baseline host packages as root or via `sudo`:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl dbus-user-session ffmpeg fuse-overlayfs git \
  openssh-server podman ripgrep slirp4netns sqlite3 uidmap
```

Harden `/etc/ssh/sshd_config.d/50-exec-host.conf` so SSH accepts public-key authentication only and blocks root login and agent forwarding:

```text
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowAgentForwarding no
```

Reload `sshd` after editing its configuration:

```bash
sudo sshd -t && sudo systemctl reload ssh
```

## 2. SSH Key and Host Fingerprint Verification

Generate a dedicated Ed25519 keypair on your Mac for the remote host and install the public key under the remote account's `~/.ssh/authorized_keys` (`0700` on `~/.ssh`, `0600` on `authorized_keys`):

```bash
ssh-keygen -t ed25519 -C "exec-host" -f ~/.ssh/exec_host_ed25519
```

On the Ubuntu host (over your cloud console or verified out-of-band session), read the exact Ed25519 host key SHA-256 fingerprint:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
# Example: 256 SHA256:4bV8n2... root@ubuntu-host (ED25519)
```

Compare the `SHA256:...` digest character-for-character when enrolling the SSH host in Exec Desktop. Never accept an unverified host key prompt.

## 3. Directory Layout and Persistent Roots

Exec separates immutable release binaries from durable runtime data and user repositories so upgrades and rollbacks never touch checkouts or history:

- `~/.local/share/exec/releases/<version>`: Extracted runner release bundles.
- `~/.local/share/exec/current`: Symlink pointing at the active release directory.
- `~/.local/share/exec/data`: Persistent daemon state, SQLite database, enrollment credentials, and run history (`0700`).
- `~/exec`: Default workspace root for cloned repositories, plans, and project `.exec/memory` notes.

Create the persistent directories under the runner user before first start:

```bash
install -d -m 0700 \
  ~/.local/share/exec/releases \
  ~/.local/share/exec/data \
  ~/exec
```

## 4. Release Bundle Install and Integrity Verification

Copy `exec-runner-linux-<arch>.tar.gz` and `exec-runner-linux-<arch>.tar.gz.sha256` (`x86_64` or `aarch64`, matching `uname -m`) to a temporary directory on the Ubuntu host, verify the archive digest, extract into a versioned release folder, and verify per-file SHA-256 digests from `manifest.json`:

```bash
VERSION="0.1.0"
ARCH="$(uname -m)"
sha256sum -c "exec-runner-linux-${ARCH}.tar.gz.sha256"

RELEASE_DIR="$HOME/.local/share/exec/releases/$VERSION"
install -d -m 0755 "$RELEASE_DIR"
tar -xzf "exec-runner-linux-${ARCH}.tar.gz" -C "$RELEASE_DIR"

python3 - "$RELEASE_DIR" <<'PY'
import hashlib, json, pathlib, sys
root = pathlib.Path(sys.argv[1])
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
for item in manifest["files"]:
    data = (root / item["path"]).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if len(data) != item["bytes"] or digest != item["sha256"]:
        raise SystemExit(f"Integrity mismatch: {item['path']}")
print(f"Verified {len(manifest['files'])} files for Exec {manifest['execVersion']}")
PY

ln -sfn "$RELEASE_DIR" "$HOME/.local/share/exec/current"
```

## 5. User Service Supervision and Lingering

Enable `systemd` user lingering so `execd` starts at boot and stays running after SSH sessions disconnect:

```bash
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
# Expected: Linger=yes
```

Install and start the bundled `systemd --user` unit:

```bash
install -d -m 0700 ~/.config/systemd/user
cp ~/.local/share/exec/current/share/systemd/execd.service.template \
  ~/.config/systemd/user/execd.service
systemctl --user daemon-reload
systemctl --user enable --now execd.service
systemctl --user status execd.service
```

Inspect structured logs with `journalctl --user -u execd.service -f`.

## 6. Unattended Provider Authentication

Remote runs execute non-interactively without a browser. Configure credentials as the runner user before starting unattended loops or chats:

- `codex`: Run `codex login` in an interactive SSH session (or copy a scoped `OPENAI_API_KEY` into a `0600` systemd drop-in) and verify with `codex --version`.
- `claude`: Run `claude setup-token` or provide `ANTHROPIC_API_KEY` via a `0600` systemd drop-in, then verify `claude --version`.
- `pi`: Place provider credentials in `~/.pi/agent/auth.json` (`0600`) or environment variables in a `0600` drop-in, then verify `pi --version`.
- `opencode`: Configure credentials under `~/.local/share/opencode/auth.json` (`0600`) or environment variables, then verify `opencode --version`.

To supply environment keys without exposing them in shell profiles or process arguments, create `~/.config/systemd/user/execd.service.d/credentials.conf` with mode `0600`:

```ini
[Service]
EnvironmentFile=%h/.config/exec/provider.env
```

Keep `~/.config/exec/provider.env` at mode `0600`, then run `systemctl --user daemon-reload && systemctl --user restart execd.service`.

## 7. Rootless Podman Sandbox Prerequisites

Isolated sandbox execution uses rootless Podman inside the user slice. Verify subordinate UID/GID ranges and cgroup v2 controllers:

```bash
grep "^$USER:" /etc/subuid /etc/subgid
cat /sys/fs/cgroup/cgroup.controllers
```

If `/etc/subuid` or `/etc/subgid` lacks an entry for `$USER`, allocate a non-overlapping 65536-ID range and migrate Podman:

```bash
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
podman system migrate
podman build -t exec-sandbox-ubuntu24:v1 -f ~/.local/share/exec/current/share/Containerfile.sandbox ~/.local/share/exec/current/share
podman run --rm --userns=keep-id --cap-drop=ALL --read-only exec-sandbox-ubuntu24:v1 uname -srm
```

Keep `NoNewPrivileges=false` in `~/.config/systemd/user/execd.service`; setting `NoNewPrivileges=true` prevents `newuidmap` and `newgidmap` from establishing user namespaces inside `execd.service`.

## 8. Backup and Restore (SQLite and Memory)

Back up the SQLite state database under `~/.local/share/exec/data` and workspace `.exec/memory` notes without corrupting open WAL journals:

```bash
BACKUP_DIR="$HOME/exec-backups/$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 0700 "$BACKUP_DIR"
sqlite3 ~/.local/share/exec/data/exec.db ".backup '$BACKUP_DIR/exec.db'"
tar -czf "$BACKUP_DIR/data-extra.tar.gz" --exclude='exec.db*' -C ~/.local/share/exec/data .
find ~/exec -maxdepth 3 -path '*/.exec/memory' -print0 \
  | tar -czf "$BACKUP_DIR/workspace-memory.tar.gz" --null -T -
chmod 0600 "$BACKUP_DIR"/*
```

To restore, stop `execd.service`, restore `exec.db` and archives with `0700`/`0600` permissions, remove stale `-wal`/`-shm` files, and start `execd.service`:

```bash
systemctl --user stop execd.service
rm -f ~/.local/share/exec/data/exec.db-wal ~/.local/share/exec/data/exec.db-shm
install -m 0600 "$BACKUP_DIR/exec.db" ~/.local/share/exec/data/exec.db
tar -xzf "$BACKUP_DIR/data-extra.tar.gz" -C ~/.local/share/exec/data
tar -xzf "$BACKUP_DIR/workspace-memory.tar.gz" -C /
systemctl --user start execd.service
```

## 9. Pausing Service and Canceling Active Runs

- Cancel a single run: Cancel the session or loop run from Exec Desktop so `execd` terminates only that run's supervised process group.
- Pause host dispatch and drain active runs: Stop the user unit. `systemd` sends `SIGTERM` to `execd` and waits up to `TimeoutStopSec=20` while `execd` terminates active child process groups before exiting:

```bash
systemctl --user stop execd.service
```

Resume dispatch at any time with `systemctl --user start execd.service`.

## 10. Rotating and Revoking Access

- Rotate SSH keys: Append the new public key to `~/.ssh/authorized_keys`, update the host's SSH key configuration in Exec Desktop, verify connectivity, then delete the old key line from `~/.ssh/authorized_keys`.
- Revoke host enrollment immediately: Remove the host in Exec Desktop **Settings > Hosts**, delete the old public key from `~/.ssh/authorized_keys` on Ubuntu, stop `execd.service`, and remove `~/.local/share/exec/data/enrollment*` (if re-enrolling later).

## 11. Safe Uninstall

To remove the Exec runner binaries and background service while preserving all repositories, `.exec/memory` notes, and SQLite run history:

```bash
systemctl --user disable --now execd.service
rm -f ~/.config/systemd/user/execd.service
rm -rf ~/.config/systemd/user/execd.service.d
systemctl --user daemon-reload
rm -f ~/.local/share/exec/current
rm -rf ~/.local/share/exec/releases
sudo loginctl disable-linger "$USER"
```

Your checkouts and `.exec/memory` notes in `~/exec` and run history in `~/.local/share/exec/data` remain intact on disk.
