# Error UX Contract

Rules derived from the reliability review and runtime recovery work.
These govern what users see when something goes wrong.
Violations create user distrust and make the product feel broken even when it is not.

## The Core Principle

**Users are not developers.**
Error messages are not log lines.
A user seeing "WriteAcceptance::Rejected" or "sidecar handshake failed" learns nothing useful and loses confidence in the product.
A user seeing "Exec needs to restart" knows exactly what to do.

## Forbidden Terms in User-Facing Copy

Never use these words in any string that a user can read:

| Forbidden | Why |
|---|---|
| `sidecar` | Internal architecture term |
| `local service` | Internal architecture term |
| `handshake` | Protocol term |
| `transport` | Protocol term |
| `rejected` | Opaque error code |
| `bridge` | Internal architecture term |
| `WriteAcceptance` | Rust enum value |
| `SIGKILL` / `SIGTERM` | Unix signal names |
| `IPC` | Protocol acronym |
| `native process` | Internal term |
| `host unresponsive` | Internal watchdog term |

**What to say instead:**
- "Exec needs to restart." (not "the local service is unavailable")
- "Couldn't open this conversation. Try again." (not "session sync rejected")
- "Sign-in isn't available right now. Please try again." (not "auth handshake failed")

## Boot Silence

**During normal boot, show nothing.**

When `health.core === undefined`, the sidecar is still initializing.
This is not a failure. Do not show a spinner, a warning banner, or any error state.
The UI should render in a neutral ready state without any loading indicator for the boot window.

The Hub initializes with `route: 'home'` and stays there silently until the sidecar reports healthy.

## Session Synchronization Gate

**Never send session commands before the runtime is healthy.**

The conversation-switch effect must check `health.core?.state === 'healthy'` before calling:
- `releaseCoreVoice()`
- `openCoreSession()`
- `focusCoreSession()`

If these are called during boot, the sidecar responds with a rejection that looks identical to a real failure.

## Scoped vs Global Recovery

Two distinct recovery surfaces exist. Use the right one.

**Scoped recovery** (conversation failed, Exec is still healthy):
```
Couldn't open this conversation.
Try opening it again.

[Try again]
```
- Projected into the window's `ToastViewport` via `<ErrorNotice>` or `showErrorToast` (never inline in the chat content area); keep a calm neutral placeholder in the pane when an initial load has no data.
- Scoped to the failed action - clicking "Try again" retries only that action.
- Does not restart Exec or dismiss to home.

**Global recovery** (`ExecRecovery.tsx`, Exec itself is unhealthy):
```
Exec needs to restart.

Restart Exec to continue.

[Restart Exec]  [Quit Exec]
```
- Calm neutral backdrop (`z-[100]`, `bg-background`) paired with a persistent, non-dismissible Toast (`<ErrorNotice persistent ... />`) in the top-layer `ToastViewport`.
- Shown only after bounded internal recovery has been exhausted.
- No "Dismiss" button - the session is unrecoverable without a restart.

## Recovery Action Labels

| Action | Correct label | Forbidden labels |
|---|---|---|
| Relaunch the app | `Restart Exec` | "Restart service", "Reload", "Try again", "Dismiss" |
| Exit the app | `Quit Exec` | "Close", "Exit", "Dismiss" |
| Retry a scoped action | `Try again` | "Retry", "Refresh", "Reload" |
| Cancel a running operation | `Cancel` | "Stop", "Abort", "Kill" |
| Cancel with confirmation | `Stop and close` | "Force quit", "Kill process" |
| Keep a running operation | `Keep running` | "Continue", "Don't cancel", "Dismiss" |

## Restart and Quit Implementation

`Restart Exec` must call `restartExec()` from `apps/desktop/ui/platform/tauri/app.ts`.
This invokes the Tauri controlled relaunch path, which runs exit teardown (process group termination) before relaunching.

`Quit Exec` must call `quitExec()` from `apps/desktop/ui/platform/tauri/app.ts`.
This invokes the Tauri controlled exit path, which runs exit teardown before exiting.

**Do not** use `window.close()`, `process.exit()`, or any path that skips the Tauri exit handler.
Skipping the handler leaves supervised child processes running.

## Authentication Navigation

After Clerk sign-in, route to Exec Console home only on the signed-out to signed-in transition.
Background token refresh must never show, raise, or focus a window.
After Clerk sign-out, show the auth window only on the signed-in to signed-out transition.

OAuth callback failures must render a focused recovery action that returns to the sign-in screen.
Do not leave a blank callback window or expose provider, token, callback, or configuration details in user-facing copy.

## Operation Progress Copy

Progress messages shown in `ProgressModal` come from the operation's `message` field.
These are set in the Rust operation handlers and must use plain language.

Good: "Cloning repository...", "Setting up project...", "Registering folder..."
Bad: "Running git clone with --recurse-submodules", "Executing scaffold pipeline"

The phase field (shown below the progress bar) shows the internal phase name with underscores replaced by spaces.
This is acceptable because it is small, secondary, and technical context that developers expect.

## Toast-Only Error Surface Contract

All user-facing errors across Exec Console, Auth, and standalone windows are surfaced exclusively through Exec Toast (`ui/components/ExecToastCard.tsx`, `ui/components/toast.tsx`, and `ui/components/ErrorNotice.tsx`). Never build inline error banners, inline `<p role="alert">` error text, or custom floating alert divs inside layouts, modals, drawers, or panels. Agents implementing or modifying any error path must follow [`.agents/skills/error-toast/SKILL.md`](../../.agents/skills/error-toast/SKILL.md).

- **Unified Visual Anatomy (`ExecToastCard.tsx` + `ui/styles/index.css`)**: Calm `--floating-panel` card (`border-strong`, `rounded-card`, `shadow-floating`) with a soft `20px` leading status badge, `13px` title, optional `12px` muted description, compact top-right `X` dismiss button, compact single-row height when actionless, and seamless bottom-right action buttons (`mt-3`, no divider line and no secondary footer band) when actions are present.
- **Imperative errors** (event handlers, shortcuts, async mutations): call `showErrorToast(message, uniqueIDOrOptions)` from `ui/components/toast.tsx`.
- **Controlled recovery errors** (stateful `error` owners with retry or dismissal): render `<ErrorNotice>` from `ui/components/ErrorNotice.tsx` (or `<SettingsError>`), which renders `null` inline and projects the message, optional `Try again` / `Restart Exec` / `Quit Exec` bottom action, and controlled `onDismiss` into the window's `ToastViewport`.
- **Voice failures**: play the distinct `VoiceCue::Error` audio cue (`voice-error.wav`) immediately; in Exec Console surface the recovery Toast (`VoiceErrorGate` / `showErrorToast`), and when Exec is in the background keep the floating Companion Voice Pill actionable (`Try again` / `Permissions` + `Dismiss`).

```tsx
<ErrorNotice
  title="Couldn't complete that action"
  description={specificMessage}
  onDismiss={() => clearError()}
/>
```

For recoverable errors where a retry is available, add an action:
```tsx
<ErrorNotice
  title="Couldn't open this conversation"
  description="Try opening it again."
  action={{ label: 'Try again', onClick: retry }}
/>
```

Return the recovery promise so the action can show progress and handle failure.
Retries must target the failed feature, account, and resource. Keep message and
recovery together; replacing or dismissing a message clears its old recovery.
A late completion must not alter a replacement notice or another workspace.
Keep recovery callbacks stable for the same target. A different callback target
starts a fresh notice lifetime, even when its message is identical.
Dismissal removes only the notice, never unsaved data or a running operation.
Do not expose raw exceptions or promise that unsaved work survived a fatal error.
Incompatible versions need update guidance and Quit Exec, rather than a restart
that would launch the same incompatible version.

Unsaved canvas close offers Save, Ignore, and Cancel. Save flushes and publishes
the draft. Ignore waits for work already running, releases clients and listeners,
then removes the draft without starting a save or replaying failed edits. Cancel
leaves it open. Use distinct Saving and Closing progress copy.

## Health Banner Copy

The service health banner (when shown) must say **"Exec"**, not:
- "Vox's local service"
- "the service"
- "the agent"
- any developer term

| State | Title copy |
|---|---|
| `booting` / `recovering` | "Exec is preparing." |
| `healthy` | "Exec is ready." (banner not shown) |
| `unavailable` | "Exec needs to restart." |

## Voice Status Copy

| State | User-facing copy |
|---|---|
| `idle` | (no copy - silent) |
| `listening` | "Listening" |
| `thinking` | "Thinking" |
| `narrating` / speaking | "Speaking" |
| `acting` | "Working" |
| `awaiting` | "Waiting" |
| `error` | "Something went wrong" |
