# Implementation Patterns

Recurring patterns that have been solved correctly once. Use these, do not reinvent.

## Pattern: Progress Modal for Running Operations

**Problem:** Showing a full Astryx `Dialog + Layout` during a loading state inflates to `max-height` because the flex chain inside `Layout` resolves percentages against the dialog's `max-height`.

**Solution:** Two separate renders - one for the form state, one for the loading state.

```tsx
// In any modal that has a running operation:
<>
  {/* Compact overlay - only while running */}
  {visibleOperation && (
    <ProgressModal
      open={open && active}
      operation={visibleOperation}
      onCancel={confirmCancel ? cancelActive : () => setConfirmCancel(true)}
      cancelling={cancelling}
      confirmCancel={confirmCancel}
      onDismissConfirm={() => setConfirmCancel(false)}
      cancelCopy="Description of what will be stopped and cleaned up."
    />
  )}

  {/* Full form - only when idle */}
  <Modal
    open={open && !active}
    title="Modal title"
    ...
  >
    {/* form content */}
  </Modal>
</>
```

Source: `apps/desktop/ui/hub/modals/ProgressModal.tsx`
Example: `apps/desktop/ui/hub/modals/OpenGitHubModal.tsx`

## Pattern: Finite IPC Call

**Problem:** `invoke()` has no timeout. A hung Rust command hangs the UI indefinitely.

**Solution:** Use `invokeFinite` from `shared/ipc.ts` for all background commands.

```ts
// CORRECT - has 45s watchdog
export const someCommand = (input: Payload): Promise<Result> =>
  invokeFinite('some_command', input);

// WRONG - unbounded
export const someCommand = (input: Payload): Promise<Result> =>
  invoke('some_command', input);
```

Exceptions that legitimately need no timeout (use raw `invoke` with a comment):
```ts
// Native folder picker - user paces this
export const pickFolder = (title: string): Promise<string | null> =>
  invoke('pick_folder', { title });
```

Source: `apps/desktop/ui/shared/finite-call.ts`, `apps/desktop/ui/shared/ipc.ts`

## Pattern: Service-Gated Session Sync

**Problem:** Sending session commands during boot causes `WriteAcceptance::Rejected`, which surfaces as a fake conversation failure.

**Solution:** Gate the sync effect on confirmed healthy state.

```tsx
// In the conversation-switch effect:
useEffect(() => {
  if (!maySynchronizeConversation(health.core?.state, activeThreadId, liveSessionId)) {
    return; // silent - booting or not ready
  }
  // ...send commands
}, [health.core?.state, activeThreadId, liveSessionId]);
```

The `maySynchronizeConversation` helper (from `shared/conversation-recovery.ts`) returns `false` when:
- `health.core?.state` is not `'healthy'`
- `activeThreadId` is null
- The session is already synced

Source: `apps/desktop/ui/shared/conversation-recovery.ts`
Example: `apps/desktop/ui/hub/main.tsx`

## Pattern: Scoped vs Global Recovery

**Problem:** A post-boot command rejection needs to distinguish "Exec is broken" from "this conversation had a transient error."

**Solution:** Refresh health once after rejection, then route based on the result.

```tsx
const handleSyncError = async (error: unknown) => {
  const freshHealth = await refresh();
  const disposition = conversationFailureDisposition(freshHealth);
  
  if (disposition === 'global_recovery') {
    setCoreUnavailable(true); // show ExecRecovery overlay
  } else {
    setConversationSyncFailed(true); // show scoped "Try again" banner
  }
};
```

Source: `apps/desktop/ui/shared/conversation-recovery.ts`

## Pattern: Operation with Cancellation

**Problem:** Long-running Rust operations need cooperative cancellation and clean state on cancel.

**Solution:** The `useManagedOperation` hook wraps the lifecycle.

```tsx
const operation = useManagedOperation<ResultType>((terminal) => {
  if (terminal.state === 'succeeded' && terminal.result) {
    // handle success
  } else if (terminal.state === 'cancelled') {
    onClose();
  }
});

// Start
await operation.start(() => someRustOperation(params));

// Cancel
void operation.cancel();

// Reset on close
operation.reset();

// Check state
operation.isActive   // boolean
operation.snapshot   // OperationSnapshot | null
operation.startError // string | null
```

Source: `apps/desktop/ui/shared/react/use-managed-operation.ts`

## Pattern: Registered Child Process

**Problem:** Child processes in separate process groups survive the parent app exit unless explicitly tracked and terminated.

**Solution:** Use `TrackedChildGroup` RAII guard.

```rust
// CORRECT - automatically registers and unregisters
fn spawn_with_tracking(app: &AppHandle) -> Result<()> {
    let (child, _token) = TrackedChildGroup::spawn(
        Command::new("git").args(["clone", url, dest]),
    )?;
    // _token auto-deregisters when it drops
    Ok(())
}

// WRONG - not tracked, survives app exit
fn spawn_untracked() -> Result<()> {
    Command::new("git").args(["clone", url, dest]).spawn()?;
    Ok(())
}
```

Source: `apps/desktop/src-tauri/src/operation/process.rs`

## Pattern: Atomic File Save

**Problem:** Writing directly to a file corrupts it on crash. Rename-then-sync is durable but only if the parent directory is also synced.

**Solution:** Write to temp → verify mtime → rename → sync parent.

```rust
// Use the provided helper, do not roll your own
save_file_atomically(&path, content, mtime_check)?;
```

The helper in `apps/desktop/src-tauri/src/fs.rs`:
1. Checks the file's mtime matches the client's snapshot.
2. Writes content to `<parent>/.exec-save-<uuid>.tmp`.
3. Renames the temp file over the destination (atomic on POSIX).
4. Calls `sync_parent_directory(parent)` to flush the rename to disk.
5. Removes any stray temp file on failure.

## Pattern: Auth Navigation

**Problem:** Background session refresh can accidentally repeat the same window-routing side effects as an interactive sign-in.

**Solution:** Keep Clerk token synchronization separate from native window routing.
Route to Console only when native auth state changes from signed out to signed in.
Route to Auth only when native auth state changes from signed in to signed out.

```rust
let (generation, became_signed_in) = service.synchronize(token, expires_at, user)?;
bridge.update_auth(token, expires_at, generation);
if became_signed_in {
    show_console_home();
    hide_auth();
}
```

Schedule the next webview synchronization from the JWT `exp` claim with a small skew.
Do not use a fixed polling interval or Clerk's longer-lived session expiry as the bearer-token expiry.

Source: `apps/desktop/ui/shared/ClerkSessionBridge.tsx`, `apps/desktop/src-tauri/src/auth/mod.rs`

## Pattern: Clerk Frontend API Transport

Clerk's native client bearer conflicts with WebKit's automatic cross-origin `Origin` header.
Both desktop webviews therefore install one process-wide `fetch` wrapper before Clerk initializes.
The wrapper intercepts only requests whose host exactly matches the Frontend API host encoded in the configured Clerk publishable key.
All other requests continue through the original WebKit `fetch` implementation.

The wrapper is intentionally permanent for the lifetime of each webview because Clerk can refresh its client at any time.
Installation is idempotent so React Strict Mode and hot reload cannot wrap `fetch` twice.
The Rust command independently derives and binds the exact host from the publishable key, strips `Origin` and `Host`, uses one pooled finite client, and caps response bodies.
Never log Frontend API URLs, query strings, request bodies, response bodies, or serialized Clerk errors.

The pinned `@clerk/react` 6.12.10 and ClerkJS 6.25.13 runtime must use `useSignIn` from `@clerk/react/legacy` with `authenticateWithRedirect()` because the non-legacy `signIn.sso()` path bypasses the desktop transport and navigates the WebView.
Treat any Clerk package upgrade as the trigger to re-evaluate this boundary.
Move to a supported non-legacy API only after its installed implementation delegates to the desktop transport and real system-browser sign-in passes in both development and packaged callback flows.

Source: `apps/desktop/ui/shared/clerk-fapi-transport.ts`, `apps/desktop/src-tauri/src/auth/mod.rs`

## Pattern: Exec Console Navigation

Opening or routing the Exec Console window:

```ts
// Open and route to home
await openExecConsole('home');

// Open and route to the live/voice view
await openExecConsole('live');

// Open and route to a specific thread
await openExecConsole(`thread:${threadId}`);

// Open and route to settings/permissions
await openExecConsole('perms');
```

The function is exported from `apps/desktop/ui/shared/ipc.ts` as `openExecConsole`.
The underlying Tauri command is `open_exec_console`.

## Pattern: Cooperative Memory Cancel

**Problem:** Cancelling the execm daemon with SIGKILL leaves WAL unflushed.

**Solution:** Send an out-of-band cancel frame and wait for acknowledgement.

```ts
// In execmClient.ts - the cancel sequence:
// 1. Send Control::Cancel frame (bypasses work queue)
// 2. Wait cancelGraceMs for acknowledgement
// 3. Only kill if no ack received within grace period
await client.cancel('session-id');
```

The execm daemon handles:
- In-flight cancel: finish current item, then acknowledge.
- Queued cancel: drain queue, acknowledge.
- Duplicate cancel: acknowledge immediately.
- Shutdown cancel: reject if already shutting down.

Source: `packages/memory/execm/src/cancel.rs`, `packages/memory/execm/src/daemon.rs`

## Pattern: Protocol Version Sync

When the sidecar protocol schema changes, four files must stay in sync:

1. `packages/core/src/sidecar/protocol.schema.json` - source of truth
2. `packages/core/src/sidecar/protocol.generated.ts` - TypeScript types (regenerated)
3. `apps/desktop/src-tauri/src/sidecar/protocol_version.generated.rs` - Rust version constant (regenerated)
4. `packages/core/test/golden/sidecar-protocol.ndjson` - golden fixture (version hash must match)

Run `npm --prefix packages/core run protocol` after any schema change, then update the golden fixture hash.
