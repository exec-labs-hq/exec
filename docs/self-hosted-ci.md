# Self-hosted macOS CI

All seven CI workflows target `[self-hosted, macOS, ARM64, exec-ci]`.
Their job names and verification commands remain the required branch checks.
Two registered runners execute up to two jobs concurrently; remaining jobs queue
without using GitHub-hosted compute. Jobs send status and logs to GitHub; dependency caches
and build outputs are not archived or uploaded.
This replaces Linux CI coverage with macOS ARM64 coverage.

## Runner on this Mac

- Repository: `Abdul-Maajith/exec` (private).
- Runner names: `exec-macos-arm64` and `exec-macos-arm64-2`, label: `exec-ci`.
- Installations: `~/.local/share/github-actions/exec` and `exec-2`, outside the source checkout.
- Each installation owns its `_work/exec/exec` checkout and `_work/_tool` tool cache.
- Each LaunchAgent sets `RUSTUP_HOME` to its own `_work/_tool/rustup`, keeping toolchain updates separate.
- Services: `actions.runner.Abdul-Maajith-exec.exec-macos-arm64` and the `-2` variant (LaunchAgents).
- Both services use CPU niceness 10. Rust jobs allow two build workers and two test threads.

Each LaunchAgent starts at login and runs while this macOS account is logged in.
The Mac must stay awake and connected to the internet. Logging out, shutting
down, or sleeping takes the runner offline and leaves jobs queued.

```bash
cd ~/.local/share/github-actions/exec
./svc.sh status
./svc.sh stop
./svc.sh start
```

Runner diagnostics are in `_diag/` under the installation. Service logs are in
`~/Library/Logs/actions.runner.Abdul-Maajith-exec.exec-macos-arm64/`.
Use the same commands from `exec-2` to control the second worker.
Check the repository's **Settings > Actions > Runners** for online/busy status,
and the PR's **Checks** tab for results. Each job's setup log identifies the
runner that executed it. Queued jobs need all four labels above to match.

## Provision another Apple Silicon Mac

Install Xcode Command Line Tools, Homebrew, and rustup first. Then install:

```bash
brew install meson ninja cmake pkgconf ripgrep postgresql@16
```

The shared Rust setup first requires `${CARGO_HOME:-$HOME/.cargo}/bin/rustup`
and publishes that directory before configuring the toolchain. It does not
invoke a profile-modifying installer when provisioning is missing.

The workflows install Node 22, the Go version in `services/api/go.mod`, and
stable Rust with Clippy and rustfmt. Studio installs its locked Playwright
Chromium version. Native jobs locate Clang's runtime libraries dynamically.
Keep Homebrew and `~/.cargo/bin` in the PATH captured when configuring the
runner. After changing that PATH, run `./env.sh` and restart the service.

From **Settings > Actions > Runners > New self-hosted runner**, choose macOS
ARM64. Download and checksum-verify the package using GitHub's instructions,
and register it in a private directory outside the repository. Add `exec-ci`
to its labels during configuration. Use the short-lived registration token
only for configuration; never save it in a workflow, documentation, or Git.

After configuring, install and start the service from the runner directory:

```bash
./svc.sh install
./svc.sh start
./svc.sh status
```

GitHub's runner updates itself. Dependencies and disk capacity remain the
machine owner's responsibility. Go module/build caches, Cargo registry/git
caches, npm's download cache, and browser downloads persist locally outside the checkout. Remote caching in
`setup-go`, `setup-node`, and `actions/cache` is disabled or removed to avoid
large post-job uploads. Checkout still cleans ignored build outputs inside the
repository, including Cargo target directories, so those are rebuilt locally.
Dependency and toolchain downloads still use their normal package registries.

## Changes from hosted CI

- Every workflow selects this Mac, including the already-macOS desktop host job.
- Same-repository PRs and manual runs remain enabled. Pushes do not duplicate
  the PR checks, and merges do not trigger another set. Fork PR jobs are
  skipped before checkout. Checkout does not persist its GitHub token.
- The audio build uses Homebrew instead of APT, CoreAudio instead of ALSA,
  and macOS `shasum` for the pinned Silero model's checksum verification.
- Playwright installs Chromium without Linux system-package installation.
- The UI build writes under `RUNNER_TEMP`, separate from development outputs.
- API tests replace the Linux PostgreSQL container with PostgreSQL 16 binaries.
  `scripts/ci/with-test-postgres.sh` starts a fresh cluster in a private temporary
  directory, accepts connections only through its private Unix socket, creates
  separate integration and migration databases, and applies migrations before
  running the command. EXIT, INT, and TERM cleanup stops the server and removes
  its files. Cancellation first terminates the command's process group, with a
  two-second grace period before forcing termination. Startup and shutdown waits
  are bounded. A shutdown failure preserves
  the directory for diagnosis and fails the command. A hard kill or power loss
  cannot run cleanup; inspect any leftover `/tmp/exec-ci-postgres.*` directories
  and stop their servers before removing them.

To verify locally with disposable databases for the full Go coverage:

```bash
bash scripts/ci/with-test-postgres.sh bash scripts/agents/agent-verify
```

## Trust boundary

Jobs run as the logged-in macOS user and can access that user's files and
credentials. This initial test uses the existing account; a dedicated macOS
account or machine is preferable for ongoing use. Only trusted repository
writers should be able to change and run workflows. The PR guard is not an
isolation boundary against a repository writer. Keep the repository private;
review the runner policy before changing visibility or adding collaborators.

To retire the runner, stop and uninstall its service with `./svc.sh stop` and
`./svc.sh uninstall`, then remove its registration in GitHub's runner settings.
Jobs keep queuing until a matching runner is available or workflows are changed.

References: [GitHub runner setup](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners),
[runner requirements and routing](https://docs.github.com/en/actions/reference/runners/self-hosted-runners).

See the [RCA and reproduction evidence](self-hosted-ci-rca.md) for the original
Rust PATH failure, duplicate triggers, and worker concurrency decisions.
