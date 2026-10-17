# Self-hosted CI: duplicate runs, Rust setup failure, and queueing

## Observed failures

PR #4 at commit `6ca3cf31` created both push and pull-request runs for each of
seven workflows. That produced fourteen jobs for one change. GitHub assigned
them to the single registered runner, `exec-macos-arm64`, one at a time.

All five reported Rust failures stopped in **Setup Rust toolchain**:

| Workflow/event | Evidence |
| --- | --- |
| Desktop Rust, push | [Failed run](https://github.com/Abdul-Maajith/exec/actions/runs/39044468643) |
| Desktop Rust, PR | [Failed run](https://github.com/Abdul-Maajith/exec/actions/runs/39044472805) |
| Audio engine, push | [Failed run](https://github.com/Abdul-Maajith/exec/actions/runs/39044468689) |
| Audio engine, PR | [Failed run](https://github.com/Abdul-Maajith/exec/actions/runs/39044472808) |
| Runtime diagnostics, push | [Failed run](https://github.com/Abdul-Maajith/exec/actions/runs/39044468708) |

Each failed setup log contains:

```text
if ! command -v rustup &>/dev/null; then
error: could not amend shell profile: '/Users/abdulmaajith/.tcshrc':
Permission denied (os error 13)
```

These runs did not reach Rust compilation, Clippy, or tests. Their logs do not
establish whether those subsequent checks pass.

## Root cause and reproduction

The runner service reads its saved `.path` when it starts. Its original PATH
included `/opt/homebrew/bin` and omitted `/Users/abdulmaajith/.cargo/bin`.
Running Bash with that exact saved PATH reproduced these lookups:

```text
command -v rustup  -> no result
command -v cargo   -> /opt/homebrew/bin/cargo
command -v rustc   -> /opt/homebrew/bin/rustc
```

The existing `/Users/abdulmaajith/.cargo/bin/rustup` was executable and reported
rustup 1.29.1. The toolchain action checks `command -v rustup`, so the incomplete
service PATH caused it to invoke its installer. That installer then attempted
to edit the root-owned, mode-0644 `.tcshrc` and failed. Changing that file's
ownership or suppressing installer errors would not fix the missing PATH entry.

Executing the new bootstrap with the original saved PATH returned success.
Applying its `GITHUB_PATH` output made the next Bash process resolve rustup
from `.cargo/bin`, and successfully report Cargo and Rust 1.99.1.

The duplicate trigger is independently visible in the workflow configuration:
both `push` and `pull_request` were enabled. Both events' live run records have
the same head SHA. No additional runner existed to execute their jobs in parallel.

## Resolution

- All seven workflows run on `pull_request` and explicit manual dispatch.
  Branch pushes and merges do not create another set of these CI runs.
- A shared local Rust setup action requires provisioned rustup, publishes its
  bin directory before the toolchain action probes it, and fails clearly if
  provisioning is missing. Both runner services also capture the corrected PATH.
- The Mac has 11 CPU cores and 18 GiB RAM. Two repository-scoped workers use
  separate installation, `_work`, checkout, and tool-cache directories. They
  share the `exec-ci` label so GitHub can route any ready job to either worker.
  Each LaunchAgent sets a separate `RUSTUP_HOME` under its own tool cache;
  both use verified copies of the installed toolchain as their initial state.
- The services use CPU niceness 10. Each Rust job permits two Cargo build
  workers and two Rust test threads. Tests remain parallel, with capacity left
  for the other CI worker and interactive applications. A third worker is not
  provisioned for this initial 18-GiB configuration.
- GitHub cache transfers remain disabled. Package/tool downloads, normal logs,
  and status updates continue to use their normal endpoints.

## Verification

The seven no-duplicate-trigger regressions and five Rust bootstrap/resource
regressions were demonstrated failing before the workflow changes, then passing
after them. The bootstrap tests exercise the actual composite action's Bash:
an installed rustup outside the inherited PATH becomes discoverable in the next
step, and missing rustup fails before the automatic installer can be reached.

Workflow linting and the existing contract tests also validate the shared setup,
unchanged required check names, no remote cache uploads, locked Cargo checks,
and remote-harness feature coverage. Full repository verification and the new
GitHub runs must be checked separately; passing bootstrap alone does not imply
that later builds or tests passed.

Local verification after the fix passed all 25 gates in 432 seconds with
`CARGO_BUILD_JOBS=2` and `RUST_TEST_THREADS=2`, including the native QA and
Desktop Rust test gates that had timed out in the previous local run.
