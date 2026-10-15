# Testing Contract

Rules for verification gates, regression tests, and the definition of Done.

## Definition of Done

Run every gate below through `bash scripts/agents/agent-verify` (parallel, mandatory; see `.agents/skills/fast-test-case-verify/SKILL.md`). Do not hand-run them in sequence.

The default runner includes a `native-inputs` prerequisite gate that builds and
stages the five host-architecture desktop executables through the existing
sidecar builder. `tauri-rust`, `reliability-faults`, and focused `tauri-clippy`
wait for that gate to pass; unrelated gates run concurrently. A failed staging
gate blocks its consumers before Cargo can copy incomplete packaging inputs.
The prerequisite participates whenever a native consumer is selected and cannot
be skipped while that consumer runs. Use `--only native-inputs` to stage alone.
The default run has 19 gates; `--with-build` adds the renderer bundle gate (20).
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

Known pre-existing failures as of 2026-07-25:
- Core TS: 7 pre-existing failures (unrelated to reliability work).
- Engine Rust: 2 pre-existing failures (clang linker on CLT 21 - workaround documented in [`docs/architecture/toolchain.md`](toolchain.md)).

If your change increases the failure count, that is a regression.
If your change decreases the failure count, document why.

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
