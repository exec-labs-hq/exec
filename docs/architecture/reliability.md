# Reliability Contract

Lessons derived from F1-F5 independent audit findings and T21 runtime recovery.
Every rule here was validated by a fail-then-pass regression test.

## F1 - Process Group Teardown at Exit

**The problem:** Supervised child processes (git clone, scaffold) lived in their own process groups so they survive the parent shell. On app exit, they were reparented to launchd and kept running indefinitely.

**The contract:**

- Every child process launched by the desktop must be registered in `ChildProcessRegistry` (`apps/desktop/src-tauri/src/operation.rs`).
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

**The problem:** Killing a child daemon with immediate SIGKILL leaves no chance for clean state flush or graceful protocol termination.

**The contract:**

- Send a cooperative cancel request to the child process first.
- Wait up to `cancelGraceMs` for an acknowledgement.
- Only escalate to SIGKILL if the child does not acknowledge within the grace period.

**Queue semantics:**
- A bounded work queue prevents unbounded backpressure.
- Out-of-band control frames bypass the work queue so a cancel arrives even when the queue is full.
- The daemon handles in-flight, queued, duplicate, and shutdown cancellation states via a `Control` state machine.

**Do not:**
- Send SIGKILL as the first response to a cancel request.
- Block indefinitely waiting for a child to acknowledge cancellation.
- Let the work queue grow without a bound.

## F3 - Finite IPC Watchdog

**The problem:** Tauri `invoke()` calls had no timeout. A hung native command would hang the UI indefinitely with no user recourse.

**The contract:**

- All IPC commands called from the UI must use `invokeFinite` from `apps/desktop/ui/platform/tauri/client.ts`.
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

**Amended by F7:** the 45-second watchdog applies to *local* commands only.
A command that can enter the Harness Host bridge path must use `invokeHarness`, which is bounded by the composed native deadline plus IPC grace.
Supervising a bridge-path command with the local watchdog is what produced the false recovery screen described in F7.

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
- Never use developer terms in the recovery copy. See [`docs/architecture/error-ux.md`](error-ux.md).

## F6 - Never Block a Callback the OS Owns

Some code does not run on our threads. Event taps, audio render callbacks, and
FFI callbacks run on paths the operating system schedules and polices. Two rules
apply to every one of them, and both were learned from a `SIGABRT` in the voice
key tap.

**Rule 1: do no slow work there.**
macOS gives a `CGEventTap` callback roughly one second before it declares the tap
unresponsive and disables it. The callback used to call
`WebviewWindow::is_focused()`, which posts a message to the main thread and blocks
on the reply with no timeout. Whenever the UI was busy, the tap was killed.

Never call these from an OS-owned callback:

- `WebviewWindow` getters such as `is_focused`, `is_visible`, `inner_size`.
  They are `window_getter!` macros: `send_user_message` then a blocking `rx.recv()`.
- Any `Mutex` that another thread holds across slow work.
- Anything that allocates, does IO, or waits on a channel without a bound.

Do this instead: read an `AtomicBool`/`AtomicU64`, decide, `try_send` a `Copy`
value onto a bounded channel, and return. A dedicated worker thread does the real
work. A full queue must drop, never wait: a stalled worker must not stall input.

`EXEC_FRONTMOST` in `apps/desktop/src-tauri/src/main.rs` exists for exactly this
reason. It is written from `WindowEvent::Focused` on the main thread and read
lock-free everywhere that cannot afford to block.

**Rule 2: a panic in an `extern "C"` callback kills the whole process.**
Rust cannot unwind into C, so the panic becomes `panic_cannot_unwind` and then
`abort()`. There is no recovery and no error dialog. Inside such a callback:

- No `.unwrap()` or `.expect()`, including on `Mutex::lock`. A mutex poisoned by
  any other thread turns into a process kill.
- No indexing or slicing that can go out of range.
- Never assume a pointer the OS handed you is non-null. macOS passes a null
  `CGEventRef` with `kCGEventTapDisabledByTimeout` and
  `kCGEventTapDisabledByUserInput`.

**Watch for safe wrappers that assert before you get control.**
`core-graphics` calls `CGEvent::from_ptr(event)` *before* invoking our closure.
That expands to `debug_assert!(!ptr.is_null())`, so a null event aborts the app in
debug builds and is undefined behaviour in release, where `debug_assert!` is
compiled out and `NonNull::new_unchecked(null)` runs. A guard inside our closure
cannot help, because the assert happens first. When a wrapper takes ownership of
an OS pointer before handing it over, bind the C API directly and null-check
yourself. See `apps/desktop/src-tauri/src/hotkey/fn_key.rs`.

**Review checklist for any new OS-owned callback.**

1. Does it call anything that can block? It must not.
2. Can anything in it panic? It must not.
3. Does it dereference an OS pointer without a null check? It must not.
4. Is the hand-off to real work bounded and non-blocking?

## F7 - Request Admission, Response Guarantees, and Deadline Composition

**The problem:** interacting with Codex or Pi intermittently showed "Exec needs to restart" although nothing had crashed.
The Harness Host classified a legitimately reordered request id as a duplicate and dropped it with no response.
Its caller then waited past the renderer's watchdog, which reported the whole application as unavailable.

**Admission decides on identity, never on order.**
Request ids are committed monotonically with successful writer admission, but are not delivered in that order because the reserved priority lane may overtake the ordinary lane.
A high-water mark, a "greater than the last id" check, or any order-derived rule will misclassify a valid request as a replay.
Compare identity, and only identity.

**A true duplicate must not execute twice, and must not be answered.**
The desktop holds exactly one waiter per correlation id.
Answering a duplicate settles the *original* caller with the wrong outcome while its real execution continues, so the correct handling is: no execution, no response, one payload-free diagnostic, one counter.
Guarantees are stated per unique correlation id, never per frame, because two frames can carry the same id.

**Exact suppression does not require unbounded memory.**
`RequestIdTracker` keeps in-flight ids plus a contiguous floor and a small window of ids above it.
The window tracks reordering distance, not request count, and collapses as gaps fill.
A capacity constant with an eviction policy is not an acceptable substitute: it reintroduces a window in which a real duplicate executes twice.
The producer must not leave permanent numeric gaps: allocation, pending-waiter registration, and enqueue are one transaction, and a rejected enqueue does not consume an id.
Priority traffic may overtake normal traffic, but only for a bounded burst, so an older normal frame cannot be starved forever.

**While the transport is live, every admitted id gets exactly one terminal response.**
Silence is not an outcome.
If the epoch dies first, the desktop settles every pending caller as disconnected (`fail_all_pending` on reader EOF).
A `finally` releases admission state; it cannot guarantee delivery, so the guarantee is stated in terms of transport liveness.

**Deadlines are composed, never chosen.**
```text
native deadline = sum(enforced phase bounds) + scheduling margin
client deadline = native deadline + IPC delivery grace
```
Every phase enforces its own bound where the work happens, because `tokio::time::timeout` drops a future but cannot cancel `spawn_blocking` work.
A phase that cannot enforce a bound must not appear in the policy; bound the wait for it instead.
The policy lives in `packages/core/src/harness-host/deadlines.ts` and generates the Rust constants, so `npm run protocol:check` fails on drift.
Never hand-copy a deadline between languages: comparing two hand-written constants proves nothing.

**A timeout is an unknown outcome, not a cancellation.**
Work may still be completing.
Never tell the user it was cancelled or undone, keep the durable ledger as the source of truth, and reclaim any native resource that arrives late (`reclaim_unacknowledged_session`).
An unmatched or undeliverable successful `session.ready` response must enqueue session interruption and close at the bridge boundary; an immediate close alone races with session creation and is insufficient.
Do not release turn ownership on timeout: the native turn may still be streaming, and disowning it makes the bridge reject its own work.

**Persist recovery ownership before crossing a non-transactional boundary.**
When a native admission creates both local state and a remote resource, record the complete idempotent request first, then durably mark the outbound boundary immediately before the request.
After a lost response or restart, replay only that exact request and never settle an unconfirmed intent through a compatibility path that could create a different resource.
When work allocates an external resource before its final domain row exists, persist a cleanup obligation before allocation and retire it only after cleanup has been verified.

**Do not:**
- Infer duplicate status from execution order, arrival order, or id magnitude.
- Emit a competing response for an id that another caller already owns.
- Bound a multi-phase native command with a single wrapper and call the phases bounded.
- Let an unbounded `lock()` or condvar wait sit on any path a UI command can reach.

## F8 - Expiring Credential Admission

**Refresh before the admission boundary, not at the credential's expiry.**
If a native request requires `M` seconds of remaining credential life, the renderer must request a new credential with a lead greater than `M`.
The difference is the handoff margin for timer delay, provider work, and IPC delivery.
Do not weaken `M` to compensate for a late renderer refresh because that can let the credential expire during the protected request.

**A refresh request must bypass provider caches and remain single-flight.**
A cached synchronization may publish the same nearly expired credential and falsely look like recovery.
Timer-driven and native-required refreshes must explicitly bypass cache.
Concurrent callers share one active forced refresh, while a forced refresh received during a non-forced synchronization queues exactly once.

**Subscribe before requesting refresh, then revalidate every notification.**
Subscribing afterward loses a fast refresh in the request-to-wait gap.
A notification proves only that session state changed, not that the replacement satisfies the admission minimum.
Waiters must re-run the authoritative freshness check after every change and continue within one fixed deadline when the result is still stale.

**Credential recovery is part of the composed command deadline.**
The bounded refresh wait plus the protected request bound must remain below the renderer watchdog with explicit IPC grace.
On refresh timeout, return the existing retryable outcome and never continue with a credential known to be too old.

## F9 - Opaque wire payloads must preserve the JSON number kind

The execd protocol carries each operation payload and result as opaque JSON.
The schema modeled that as `ProtocolValue`, a union type, and typify compiled its number arm to `f64`.
A JavaScript client cannot distinguish `25` from `25.0`, so it sends the integer `25`; the daemon parsed it into the `f64`-only union as `25.0`, then every `u32` or `i64` dispatch field rejected it with "invalid type: floating point `25.0`, expected u32".
This broke every core operation with an integer field (pagination limits, counts, positions, PTY `cols`/`rows`) the moment the router began forwarding raw payloads to the daemon.

Rule: an opaque, pass-through payload must be carried as `serde_json::Value`, never re-typed through a generated value enum.
`serde_json::Value` preserves the exact number kind (`i64`/`u64`/`f64`); a hand-modeled union collapses integers to floats and cannot round-trip them.
The fix set typify to render `ProtocolValue` as `serde_json::Value` (`with_replacement`), which changes only the Rust representation, never the wire bytes (the union was untagged) or the protocol version (the schema is unchanged), so the shell client and daemon stay in lockstep.

Process corollary: a code-level fix to a compiled sidecar is not live until that binary is rebuilt and the process is restarted.
The desktop spawns execd once and keeps it; a renderer reload or a passing unit test never re-runs the old daemon.
When a payload or protocol regression appears fixed in tests but persists in the app, confirm the running daemon binary's build time before concluding anything about the fix.

## General Reliability Principles

### One Exec task may contain many native turns

A vendor event named `turn_start` or `turn_end` is not automatically an Exec task boundary.
Some coding harnesses use native turns for internal model, tool, retry, approval, or streaming iterations inside one admitted user task.
Each adapter must map its vendor's documented whole-task boundary to exactly one Exec `started` event and exactly one terminal event.
The admitted Exec turn id must remain attached to every durable task event until that terminal event is durably delivered.
Native retry and intermediate settlement signals must not release ownership or settle the ledger.
Duplicate native settlement signals must be idempotent.
Cancellation, adapter failure, and unexpected child-process exit must still settle an admitted task truthfully before ownership is released.

This is a universal adapter contract, not a vendor-specific convention.
Every adapter family must run the shared task-lifecycle conformance assertion, while each adapter keeps an explicit mapping from its own native protocol to the common boundary.
At least one cross-process regression must exercise the Node Harness Host, Rust bridge, and SQLite ledger together because adapter-only tests cannot prove persistence ownership.

### Default-Deny Voice Unlock Lease

Voice starts locked (`paused: true`) at process boot: no voice surface, global hotkey, dictation shortcut, wake-word listener, tray start action, or corner companion runs before both sign-in and onboarding completion. An authenticated Console explicitly unlocks voice through a monotonic lease (`voice_keys_pause`) only after onboarding finishes (so stale leases from retired accounts cannot unlock or re-lock newer owners), and native state resets to locked on Console reload (`on_page_load`), sign-out, and unresponsive Console `FallbackHide`.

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
