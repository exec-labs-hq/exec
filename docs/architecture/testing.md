# Testing Contract

Rules for verification gates, regression tests, and the definition of Done.

## Pre-commit Hook

Every commit runs the static-analysis steps that CI enforces, scoped to the services with staged files.
Install it once per clone with `bash scripts/hooks/install.sh` (sets `core.hooksPath=.githooks`; worktrees share it).

- **TypeScript** (`packages/core`, `packages/studio`, `packages/editor`, `apps/desktop`): `npm run lint` (zero warnings) and `npm run typecheck`, plus `npm run vendor:check` for `packages/editor` and the protocol drift checks for core contracts.
- **Go** (`services/api`): `gofmt -s -l`, `go vet`, and `golangci-lint` at the version CI pins.
- **Rust** (`apps/desktop/src-tauri`, `packages/engine`, `packages/runtime-diagnostics`): `cargo fmt --check` and `cargo clippy` with CI's exact flags (`--locked`, `-D warnings -D clippy::all`).
- **Repository**: `git diff --cached --check`, the line budget, agent-context validation, and the CI workflow contract test.

Checks run in parallel at low priority with at most four at once and a 15 minute deadline each.
A failure prints the exact command and its output and blocks the commit.
Tests are not part of the hook: they run in `agent-verify`.
The checks live in `scripts/hooks/checks.mjs`, and `scripts/hooks/checks.test.mjs` fails if a check drifts from the command in its CI workflow.
Run every check without staging anything with `node scripts/hooks/run.mjs --all`.
`git commit --no-verify` skips the hook, and CI remains the backstop.
The hook lints the working tree, not the index, so stage whole files when you can.

## Pre-push Hook

`bash scripts/hooks/install.sh` also enables `.githooks/pre-push` (`scripts/hooks/pre-push.mjs`).
It blocks direct pushes, force-pushes, and branch deletions targeting `refs/heads/main` and `refs/heads/dev` so changes to protected branches always land through a Pull Request.
Server-side branch protection rules live in `.github/rulesets/protected-branches.json` and can be applied idempotently with `bash scripts/github/apply-branch-ruleset.sh`.

## Definition of Done

Run every gate below through `bash scripts/agents/agent-verify` (parallel, mandatory; see `.agents/skills/fast-test-case-verify/SKILL.md`). Do not hand-run them in sequence.

The runner defines the current set of default gates, including `mcp-python` for
the bounded external MCP qualification client. `--with-build` adds `package-smoke`,
which builds and checks an isolated desktop release. The `native-inputs` and
`desktop-build` diagnostic gates are available individually via `--only`.
Heavy gates (compiles and large suites) share a CPU budget of `max(2, cores / 4)` slots
(`AGENT_VERIFY_HEAVY` overrides it) while light gates run immediately, so a full run never
oversubscribes the machine or starves other applications, and timing-sensitive tests are not
starved either. The runner also runs at low priority (`AGENT_VERIFY_NICE`).
The Rust gates (`tauri-test`, `tauri-clippy`, `reliability-faults`) do not need staged
sidecars: Cargo builds the binaries the tests run, so the runner drops the bundled
sidecars and staged resources from the Tauri config for those gates only
(`without_packaging_inputs`).
All of them share that one configuration so they reuse a single build.
Native verification gates, including `native-inputs`, use disposable desktop and
engine Cargo targets per run.
They disable incremental compilation and dev/test debug symbols and discard both targets
when the run exits, including when `--keep-logs` is set. For repeated local builds,
pass `--keep-rust-cache` to use the checkout's usual Cargo cache or an explicitly
configured `CARGO_TARGET_DIR`. Release packaging and CI use their own targets.

For a targeted Rust test in a temporary worktree, use the same disposable target
through the single-command mode:

```bash
bash scripts/agents/agent-verify --cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked -p exec-domain test_name
```

Native Canvas readiness measures process startup against the same four-second budget
as the app. Compilation and asset staging happen before that window: the runner prepares
Studio once and stages `exec-media.app` (`node scripts/build/stage-exec-media.mjs`) on macOS before native test gates, and CI does the same before host tests. For a direct
`cargo test` of the real Canvas/Video host on a fresh clone, first run `npm --prefix packages/studio run bundle:host` and `node scripts/build/stage-exec-media.mjs`
from the repository root. Tauri development refreshes both through `prepare-execd-dev`.
The `npm --prefix packages/studio run host` command prepares Studio through `prehost`.
CI's `desktop-rust` workflow splits verification into three jobs (`rust-lint-and-domain-tests`, `rust-host-daemon-tests`, and `rust-sidecars`), chaining `rust-sidecars` after `rust-lint-and-domain-tests` so desktop-rust uses at most two concurrent hosted macOS runners while staying within the host-test critical path.
In `crates/exec-memoryd`, integration tests compile into one `integration` target (`tests/mod.rs` with `autotests = false`), and `every_integration_test_file_is_wired_into_mod_rs` fails if a new `tests/*.rs` file is omitted from `tests/mod.rs`.
The `qa-native` gate compiles the real macOS QA input code and checks pending
AppKit registration and process-local activation suppression without changing
the human's focus. It runs on macOS; visual click/type/scroll acceptance still
requires the opted-in app and `scripts/qa/control.py`.

A task is Done only when ALL of these pass:

```
[ ] Desktop Rust: cargo fmt --all --check (no changes)
[ ] Desktop Rust: cargo test --workspace (all members pass, zero regressions from baseline)
[ ] Desktop Rust: cargo clippy --workspace --all-targets -- -D warnings (zero errors)
[ ] Engine Rust:  cargo fmt, cargo test, cargo clippy -- -D warnings
[ ] Core TS:      npm --prefix packages/core run typecheck (zero errors)
[ ] Core TS:      npm --prefix packages/core run lint (zero warnings)
[ ] Core TS:      npm --prefix packages/core run protocol:check (current)
[ ] Core TS:      npm --prefix packages/core test (all pass)
[ ] Desktop TS:   npm --prefix apps/desktop run typecheck (zero errors)
[ ] Desktop TS:   npm --prefix apps/desktop test (all pass)
[ ] Desktop TS:   npm --prefix apps/desktop run build (zero errors)
[ ] Go API:       go vet ./... && go test ./... (all pass, and nothing skipped)
[ ] Reliability:  node scripts/ci/check-reliability.mjs (audit passed)
[ ] Fault harness: node scripts/ci/reliability-faults.mjs (exit 0)
[ ] Realtime audit: node scripts/ci/check-no-cascaded-voice.mjs (no retired voice stack)
[ ] Realtime eval:  node scripts/realtime-eval.mjs (all measurable thresholds pass)
[ ] Diff check:   git diff --check (no trailing whitespace)
```

A skipped test is not a passing test. The Go suites that assert database
behaviour skip when their database is absent, so both variables must be set:

```
EXEC_TEST_DATABASE_URL            the shared test database (integration suites)
EXEC_TEST_MIGRATION_DATABASE_URL  a disposable database the migration
                                  round-trip may migrate down and back up
```

In CI both are required and their absence fails the run rather than skipping it.
Locally, run with both set before claiming a Go gate passed; `make infra` starts
Postgres and `createdb exec_migration_test` creates the second database.

Never declare Done if any of these fail, unless the failure is:
1. A pre-existing failure that was present before your change (must be verified independently).
2. An infrastructure failure unrelated to this code (must be documented with a human-approved exception).

## Regression Test Requirement

**Every reliability fix requires a regression test.**

The test must:
1. Fail with the code in its pre-fix state.
2. Pass with the code in its post-fix state.
3. Be deterministic and fast (under 5 seconds).
4. Have a name that describes the failure mode it prevents.

Good test name: `exit_teardown_kills_registered_groups_without_async_progress`
Bad test name: `test_exit_cleanup`

**Do not** claim a fix is complete without a proven fail-then-pass test.
The burden of proof is on showing the test fails first.

## Evidence-First Bug Fixes

- Reproduce the reported behavior through the closest available end-to-end user path before editing code.
- Identify and record the observed failing boundary. Clearly distinguish direct evidence from inference.
- Do not implement a speculative fix merely because it is plausible. Validate the cause or add diagnostics that can validate it.
- Fix the root cause with the smallest maintainable change, then prove the regression test fails before the fix and passes afterward.
- Evaluate reliability, security, readability, maintainability, and scalability before calling the work complete.

## Pre-Existing Failure Baseline

Before starting any fix or feature, establish the baseline test counts.

```sh
# Establish baseline
bash scripts/agents/agent-verify
```

If your change increases the failure count, that is a regression.

## Fail-Then-Pass Pattern

For Rust regression tests:

```rust
#[test]
fn descriptive_failure_scenario_name() {
    // Arrange: set up the condition that caused the original bug
    let registry = ChildProcessRegistry::new();
    // ...

    // Act: trigger the behavior
    let terminated = registry.terminate_all(Duration::from_millis(100));

    // Assert: the fix produces the correct outcome
    assert!(terminated > 0, "registry must terminate registered groups");
}
```

For TypeScript regression tests (Node test runner):

```ts
test('descriptive failure scenario name', async () => {
    // Arrange
    const client = new ServiceClient({ ... spawnFn: fakeSpawn });
    
    // Act
    await client.start();
    await client.cancel('session-1');
    
    // Assert
    assert.equal(fakeProcess.killed, false, 'cooperative cancel must not SIGKILL');
});
```

## Protocol Changes

When `protocol.schema.json` changes, the generated files go stale.
This breaks the Rust build and the TS protocol check.

After any schema change:
```sh
npm --prefix packages/core run protocol
# Verify
npm --prefix packages/core run protocol:check
```

Also update the golden fixture if the protocol version hash changes:
```sh
# Check new hash
cat apps/desktop/src-tauri/src/sidecar/protocol_version.generated.rs
# Update golden file
sed -i '' 's/<old_hash>/<new_hash>/g' packages/core/test/golden/sidecar-protocol.ndjson
```

## Design System Verification

Before any PR that touches UI files, run the design audit commands from [`docs/architecture/design-system.md`](design-system.md).
Zero token violations is the standard.

Any raw value appearing in the audit output is a violation to fix.

## Cross-Layer Fault Harness

The fault harness (`scripts/ci/reliability-faults.mjs`) runs targeted tests across all layers:
- Orchestrator supervision (3 tests)
- Core process/audio/provider faults (41 tests)
- Desktop finite IPC watchdog (6 tests)
- Desktop operation/transport/file faults (58 Rust tests)
- Audio realtime saturation policy
- Audio bounded speech buffer
- Audio stale playback cancellation
- API transport/stream faults

The harness must exit 0 before any reliability or process-management change is marked Done.

Run from repo root:
```sh
export PATH="$HOME/.cargo/bin:$PATH"
export LIBRARY_PATH="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:$LIBRARY_PATH"
node scripts/ci/reliability-faults.mjs
```

## Bounded Startup Verification

For changes that touch the startup or shutdown sequence, verify with the bounded API-startup path:

```sh
# Starts the stack, verifies API readiness, then terminates its temporary API process
make dev-smoke
```

A healthy startup shows:
1. `[dev] API ready`
2. `[sidecar] [boot] TS core ready: ...`
3. No listener remaining after the bounded supervisor terminates

## Test Isolation Requirements

- Tests must not share global state between runs.
- Tests that write to the filesystem must use `temp_dir()` with a unique suffix.
- Tests that spawn child processes must terminate them within the test.
- Tests that use real time (elapsed, timeouts) must use small values and deterministic mocks.

## Browser Test Cleanup

- Close every browser, tab, window, or browser session launched solely for testing as soon as the test is complete.
- This includes temporary terminal-browser, in-app browser, Chrome, and local preview sessions.
- Never close a browser or tab that was already open before the test or otherwise belongs to the user.

## Hosted CI runners

Hosted Mac runners are scarce: a job that waits too long for one is cancelled and shows up as a red check although no test ran.
So a suite runs on Linux unless it needs macOS.

| Workflow job | Runner | Why |
|---|---|---|
| `api`, `core`, `desktop-ui` (app UI), `desktop-e2e` | `ubuntu-24.04` | Portable suites: Go, Node, happy-dom, and Playwright's own WebKit and Chromium |
| `editor` | `macos-15` | WebKit preview tests and the `exec-media` helper |
| `studio` | `macos-15` | Motion import tests probe media with `exec-media` (AVFoundation) |
| `desktop-rust`, `voice-audio` | `macos-15` | Tauri, CoreAudio and AVFoundation code |

`scripts/agents/ci-runners.test.mjs` pins the runner of every job.
Move a job to Linux only after the same commit shows identical test IDs and outcomes on both.

### Skipping unaffected gated jobs

Hosted Mac runners have tight concurrency limits, so a change that cannot affect a macOS or heavy browser suite must not wait for one.
Every gated workflow (`desktop-rust`, `voice-audio`, `studio`, and the Editor job in `desktop-ui`, which runs after `desktop-ui` to bound peak `macos-15` demand) starts with a Linux `changes` job.
It runs `scripts/ci/changed-suites.mjs`, which reads the changed files and the exclusion lists in `scripts/ci/ci-paths.json`, and sets `run`.
Each gated job is skipped when `run` is `false`. (`Studio` runs on `ubuntu-24.04` with `ffprobe` after verifying identical test IDs and outcomes on macOS and Linux, while staying behind `changes` and `Studio gate`.)

- The lists are exclusions, so a path they do not name runs the suite. A new directory is covered by default.
- Anything the script cannot work out (a schedule, a manual run, a missing commit, a git error) runs the suite.
- Add an ignore only after checking that no test of the suite reads that path. The Rust tests read `docs/contracts`, `apps/desktop/e2e/contracts`, `apps/desktop/ui` and `services/api/internal/http/auth-completion`, so those are never ignored for them.
- The workflows keep no `paths:` filter. A workflow skipped by a filter never reports, and a required check that never reports blocks the merge.

A skipped job satisfies a required check, but a skipped matrix job reports under its unexpanded name.
So the ruleset requires one Linux `gate` job per workflow (`Desktop Host & Daemons gate`, `Studio gate`, `Editor gate`), never a macOS job directly.
The gate fails when any job failed or was cancelled while waiting for a Mac, and when a job was skipped although the suite is affected.
`voice-audio` is not a required check, so it has no gate.

`desktop-rust` and `voice-audio` also run on `main` and weekly.
Only `main` saves the Rust caches that pull requests restore, and GitHub evicts a cache unused for 7 days.

## Playwright Browser UI Integration (`desktop-e2e`)

The desktop application includes a standalone Playwright Browser UI Integration suite under `apps/desktop/e2e/` that drives the compiled Vite production bundle (`console.html` and `auth.html`) across both WebKit and Chromium against a contract-verified Tauri v2 IPC host (`PlaywrightTauriHost`) and the real bundled Studio host child process (`packages/studio/packages/host/dist/host.mjs`).

This suite runs in its own dedicated CI workflow (`.github/workflows/desktop-e2e.yml`) and npm scripts so `scripts/agents/agent-verify` remains fast and isolated:

```sh
npm --prefix apps/desktop run typecheck:e2e
npm --prefix apps/desktop run lint:e2e
npm --prefix apps/desktop run test:e2e:contracts
npm --prefix apps/desktop run test:e2e
```

When Rust wire DTOs in `exec-daemon`, `exec-domain`, `exec-memory-protocol`, or the desktop shell change, regenerate the golden DTO snapshot and re-run the contract parity gate.
The shell test owns `ClerkFapiResponse` and `ClerkSessionReceipt`. The daemon test owns the remaining keys and checks that the two sets cover `dto-goldens.json`.
Run both commands to regenerate their respective keys.
Either `UPDATE_DTO_GOLDENS=1` or `EXEC_WRITE_DTO_GOLDENS=1` triggers regeneration.

```sh
UPDATE_DTO_GOLDENS=1 cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -p exec-daemon dto_goldens
UPDATE_DTO_GOLDENS=1 cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -p app-native dto_goldens
npm --prefix apps/desktop run test:e2e:contracts
```

## Voice audio integration

CI runs `.github/workflows/voice-audio.yml` in two chained cached jobs (`engine-and-voice-integration` followed by `voice-host-tests`) backed by `scripts/ci/prepare-rust-cache.sh` and `packages/core/scripts/run-voice-integration-shard.mjs` so voice-audio uses at most one hosted macOS runner at a time. Run the hardware-free voice regression locally with `agent-verify`:

```bash
bash scripts/agents/agent-verify --only engine-fmt,engine-test,engine-clippy,voice-integration,voice-recording,voice-tools
```

The native tests compare the real 48 kHz stereo output pump against continuous reference PCM across chunk gaps, genuine EOF and interruption. The Core native integration builds and launches `exec-audiod --loopback` through the production `EngineClient`, `EngineSubstrate` and `LiveVoiceInput`; only provider events and delayed speech events are simulated. It requires native audio build dependencies but no microphone, network, account or provider key. Build failure or a missing engine fails the gate.

`test/integration/voicePlayback.native.ts` is run explicitly by `test:voice-integration`; pure Core tests keep their existing toolchain requirements. The workflow runs on pull requests and manual dispatch using the existing trusted macOS runner. A local pass does not mean that a remote CI run was dispatched.

For actual UI and acoustic validation, complete implementation first, then use the isolated desktop QA skill. Select the pill with `python3 scripts/qa/control.py --dev capture --window companion`. Its controls and Open in Exec stay on the virtual display, and QA placement is not saved as the person's normal pill position. Automated PCM checks do not substitute for listening to the full microphone/speaker/provider path.
