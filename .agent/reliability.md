# Reliability Contract

Lessons derived from F1-F5 independent audit findings and T21 runtime recovery.
Every rule here was validated by a fail-then-pass regression test.

## F1 - Process Group Teardown at Exit

**The problem:** Supervised child processes (git clone, scaffold) lived in their own process groups so they survive the parent shell. On app exit, they were reparented to launchd and kept running indefinitely.

**The contract:**

- Every child process launched by the desktop must be registered in `ChildProcessRegistry` (`apps/desktop/src-tauri/src/operation/process.rs`).
- Use the `TrackedChildGroup` RAII guard. It automatically unregisters on all return paths including panics.
- On `tauri::RunEvent::Exit`, call `ChildProcessRegistry::global().terminate_all(EXIT_TEARDOWN_GRACE)` synchronously before the async runtime winds down.
- The sequence is TERM signal → bounded grace period → KILL. Never skip straight to KILL.
- `EXIT_TEARDOWN_GRACE` is defined in `operation/policy.rs`. Do not change it without a load test.
- This teardown is synchronous on the event loop. It must not spawn async tasks.

**Do not:**
- Rely on `Child::kill()` alone - it only kills the wrapper process, not the child process group.
- Skip registration for "short" operations. Every process must be registered.
- Use async teardown at exit - the async runtime may have wound down.

## F2 - Cooperative Cancellation (not SIGKILL)

**The problem:** The memory daemon was cancelled by SIGKILL to the whole process. This left no chance for clean state flush, WAL checkpoint, or graceful protocol termination.

**The contract:**

- Send a cooperative cancel request to the child process first.
- Wait up to `cancelGraceMs` for an acknowledgement.
- Only escalate to SIGKILL if the child does not acknowledge within the grace period.
- The `execm` daemon supports an out-of-band `Control::Cancel` frame. Send it, do not kill.
- In `packages/core/src/memory/execmClient.ts`, the cancel sequence is: send cancel frame → wait `cancelGraceMs` → kill only if no ack.

**Queue semantics:**
- A bounded work queue (`WORK_QUEUE_CAPACITY = 64`) prevents unbounded backpressure.
- Out-of-band control frames bypass the work queue so a cancel arrives even when the queue is full.
- The daemon handles in-flight, queued, duplicate, and shutdown cancellation states via a `Control` state machine.

**Do not:**
- Send SIGKILL as the first response to a cancel request.
- Block indefinitely waiting for a child to acknowledge cancellation.
- Let the work queue grow without a bound.

## F3 - Finite IPC Watchdog

**The problem:** Tauri `invoke()` calls had no timeout. A hung native command would hang the UI indefinitely with no user recourse.

**The contract:**

- All IPC commands called from the UI must use `invokeFinite` from `apps/desktop/ui/shared/ipc.ts`.
- `invokeFinite` wraps `invoke` with a 45-second watchdog.
- If the watchdog fires, it rejects with a structured `hostUnresponsiveError` that the UI can handle.
- Interactive commands that legitimately have no upper bound (OAuth browser redirect, native folder picker, permissions dialog) must use `invoke` directly and include a comment explaining why.

**Exceptions (use raw `invoke`):**
- `startGoogleAuth` - user paces this in their browser.
- `pickFolder` / `pickFile` - native OS picker is user-paced.
- Permission prompts - user-paced TCC dialogs.

**Do not:**
- Use raw `invoke` for any command that a background process completes.
- Treat the 45-second timeout as a performance budget. It is a safety net.

## F4 - Atomic Save Durability

**The problem:** Atomic saves (write to temp file → rename) were not durable on power failure because the parent directory's directory entry was not synced to disk after the rename.

**The contract:**

- After every atomic rename, call `sync_parent_directory(parent)` on the directory containing the new file.
- `sync_parent_directory` is implemented in `apps/desktop/src-tauri/src/fs.rs`.
- This call is best-effort and non-fatal. Log the error but do not fail the save.
- On Windows, `fsync` on a directory may no-op. That is acceptable.

## F5 - Cleanup on Registration Cancellation

**The problem:** If a user cancelled project registration mid-flight after Exec had already run `git init`, the `.git` directory was left in the user's folder permanently.

**The contract:**

- Before running `git init`, probe whether the directory is already a git repository (`is_repository` check).
- Record the pre-mutation state as `was_repository: bool`.
- If registration fails AND `!was_repository`, call `cleanup_created_repository` to remove only the `.git` directory.
- Never delete user files. Only remove the `.git` metadata that Exec created.
- If cleanup itself fails, report `cleanup_failed` as an explicit error - do not silently swallow it.

## T21 - Bounded Runtime Recovery and Session-Gated Sync

**The problem:** The Hub's conversation-switch effect sent commands before the core sidecar was ready, causing `WriteAcceptance::Rejected` responses that surfaced as "could not switch conversations" to users. Normal boot looked like a failure.

**The contract - Rust host:**

- The host retries core runtime startup up to `CORE_START_ATTEMPTS = 3` times with bounded backoff (`CORE_RETRY_BACKOFF = [300ms, 1s]`).
- Initial failures are silent (logged only). Only after exhaustion does the host publish `service:health unavailable`.
- Bridge fatal exits and watchdog timeouts emit `exec:core-runtime-failed` (internal only), which triggers `recover_core_service`.
- `recover_core_service` guards with `begin_restart()` (one owner at a time), emits recovering health, sheds the old bridge, then calls `spawn_core_service`.

**The contract - TypeScript Hub:**

- Session synchronization must be gated on `health.core?.state === 'healthy'`.
- `health.core === undefined` means booting - show nothing to the user.
- After achieving healthy state, reconcile the latest active chat tab and thread.
- If a command is rejected after the runtime was healthy, refresh health once:
  - If still healthy: it was a scoped failure - show a compact "Try again" surface scoped to the conversation.
  - If now unhealthy: it was a global failure - show the `ExecRecovery` blocking surface.
- Never show recovery UI during normal boot.

**The contract - Recovery surface:**

- The global recovery surface (`ExecRecovery.tsx`) shows two actions: "Restart Exec" and "Quit Exec".
- "Restart Exec" calls `restartExec()` which uses the Tauri controlled relaunch path (so exit teardown runs).
- "Quit Exec" calls `quitExec()` which uses the Tauri controlled exit path (so exit teardown runs).
- No "Dismiss" button on blocking failures.
- Never use developer terms in the recovery copy. See `.agent/error-ux.md`.

## General Reliability Principles

**Every reliability fix requires a regression test.**
The test must fail with the old code and pass with the fix.
Do not claim a fix works without a proven fail-then-pass test.

**Verify pre-existing failures separately.**
Before any fix, establish a baseline of which tests already fail.
A fix should add passing tests, not change the count of pre-existing failures.

**Bounded everything.**
No indefinite waits. No unbounded queues. No unlimited retries.
Every loop, wait, and queue needs a defined upper bound.

**Teardown is synchronous at exit.**
The async runtime may have wound down. Teardown code cannot depend on `.await`.
