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

## Pattern: WebKit-Safe Focus and Layout in Interactive Controls

**Problem:** The desktop app renders in WKWebView, not Chromium.
WebKit does not move focus to a `<button>` on mouse press, so a `focusout` fires with `relatedTarget === null`.
Treating that as "focus left this component" and collapsing a container removes the pressed control from layout before mouseup, so no `click` and no `submit` ever fire.
A Chrome or headless-Chrome reproduction passes, because Chromium focuses the button.

```tsx
// Wrong: a null relatedTarget is not proof that focus left the component.
onBlur={(event) => {
  const next = event.relatedTarget;
  if (!(next instanceof Node) || !event.currentTarget.contains(next)) setExpanded(false);
}}

// Right: collapse only on a real focus move outside. A pointer press outside
// is already handled by the document-level pointerdown listener.
onBlur={(event) => {
  const composer = event.currentTarget;
  if (collapsesOnFocusOut(event.relatedTarget, (t) => t instanceof Node && composer.contains(t))) {
    setExpanded(false);
  }
}}
```

Related rules for anything the pointer can press:

- Never change layout on `pointerdown` in a way that moves the pressed element.
  If `pointerdown` hits A and `pointerup` hits B, the browser dispatches `click` on their common ancestor and the intended control never fires.
- Growth inside a vertically centered page (`justify-center`) moves every control on that page, not just the growing one.
- Extract the focus or collapse rule into a pure function so the invariant is testable without a DOM.

Source: `apps/desktop/ui/console/composer-focus.ts`, `apps/desktop/ui/console/HarnessComposer.tsx`, `apps/desktop/test/composer-focus.test.ts`.
Debugging procedure: `skills/webview-ui-debugging/SKILL.md`.

## Pattern: A Generated Projection Beside An Authoritative File

**Problem:** A coding harness reads the repository, not the product.
Anything a team knows only through the API - plan comment threads, for example - is invisible to the agent asked to do the work.
The obvious fix, writing that context into the authoritative file, is wrong: `plan.md` has one writer, a digest guard, an immutable revision history, and a parser that turns its checkboxes into sub-plans.

**Rule:** Project it into a separate generated file beside the authoritative one, and name it in the managed `AGENTS.md` block so agents know it exists.

```
API (source of truth)
      │  build the whole document, never merge
      ▼
.exec/plans/<slug>/notes.md   generated, atomic replace, removed when empty
.exec/plans/<slug>/plan.md    untouched: one writer, digest-guarded
```

A projection that is committed must earn it:

- **Complete.** No cap, no truncation, no "most recent 500". A partial record is worse than an obviously absent one.
- **Deterministic.** Identical input produces identical bytes. No clock reads, no relative ages, no locale formatting, one trailing newline. A file that rewrites itself on every open puts the whole team in a diff they did not cause.
- **Generated, and it says so.** First line declares that edits are overwritten, and the writer replaces the file whole.
- **Absent when empty.** No comments means no file, not an empty file, so a plan nobody discussed adds nothing to the repository.
- **Non-blocking.** A failed write is retried on the next change; the durable truth is in the API, so a projection failure must never surface as an error to the person.

Keep the builder a pure function (`plan-notes.ts`) so byte-determinism and completeness are unit-testable with no IO, and keep the writer in the native layer with the same atomic temp-plus-rename discipline as every other file the app owns.

Source: `apps/desktop/ui/console/cadence/plan/plan-notes.ts`, `exec_write_plan_notes` in `apps/desktop/src-tauri/src/exec/mod.rs`, `apps/desktop/test/plan-comment-threads.test.ts`.

## Pattern: The Plan Canvas

The plan document surface is a first-party CodeMirror 6 stack in
`apps/desktop/ui/console/editor/canvas/`. It is not a generic markdown editor,
and several of its rules exist because breaking them is silent.

**`plan.md` bytes are the only truth.** Everything the canvas adds - rendered
diagrams, the outline, block addresses - is derived per render and never
persisted. An unedited document must round-trip byte-identical.

**The durable task marker must survive.** A checklist line really is
`- [ ] Title <!-- exec:task=t3 -->`. The Rust side writes that marker and
`plan-identity.ts` parses it; deleting it orphans a sub-plan. It is concealed in
the view with `Decoration.replace({})` plus `EditorView.atomicRanges`, never
edited out. Two regexes must stay in agreement: `TASK_MARKER` in
`decorations/concealMarkers.ts` and `TASK_LINE` in `cadence/plan-identity.ts`.
If they drift, the reader sees something inconsistent with what the engine acted on.

**A CodeMirror theme must declare `{ dark }`.** Without it CodeMirror layers its
light base theme underneath, and that base theme styles selectors the app theme
never mentions (`.cm-gutters`, `.cm-panels`), so no amount of token styling on
top can reach them. `canvasTheme(dark)` takes the flag as a parameter and the
hook binds it to `useThemeMode()`. This was a real defect: it painted a
near-white bar down the side of every plan.

**Configuration changes go through a `Compartment`, never a view rebuild.**
Rebuilding the view discards the undo history, which would make an agent's write
the one thing on the page that cannot be taken back. Read-only, appearance, and
display mode are all compartments for this reason.

**Structure is derived once and shared.** `structure/model.ts` produces the
block tree that serves both the rail's Contents list and the agent address
space. Deriving it twice would let navigation and editing disagree about where a
section is, and the disagreement would show up as an agent editing a block the
person was not looking at.

**An agent edit is addressed and hash-guarded.** Agents do not return rewritten
files. They return `PlanEdit[]`, each naming a block and carrying the content
hash of the bytes it was shown. `applyPlanEdits` validates every address and
hash against the current document *before* writing anything, then applies them
as exactly one transaction, so the set is all-or-nothing and one `Cmd+Z`
reverses it. A stale hash is refused, and the person's bytes win. Hash the exact
bytes including trailing whitespace: normalising lets a whitespace-only change
slip past the guard, which is the case the guard exists for.

**Capture the address and hash before the agent runs, not after.** Resolving at
apply time would overwrite whatever occupies that position by then and the guard
would be decorative. See `plan-targeted-fix.ts`.

**A new diagram or block type is a registration, not an editor change.** Call
`registerModality(['lang'], { id, label, render })`. A fence with no registered
modality degrades to a labelled source block and is never an error, which is
what makes it safe for an agent to invent a fence language. Renderer output is
sanitised in `blocks/sanitize.ts` regardless of what the renderer promises, and
every render is bounded by the queue in `blocks/renderQueue.ts`.

**Navigation moves the viewport, never the caret.** `scrollToHeading` does not
touch the selection and does not focus the view. Someone clicking a section in
the rail is reading, and dropping them into edit mode is a side effect they
would not notice until they typed.

Source: `apps/desktop/ui/console/editor/canvas/`,
`apps/desktop/ui/console/cadence/plan/PlanProperties.tsx`,
`apps/desktop/test/plan-canvas.test.ts`.
