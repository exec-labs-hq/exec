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
- Displayed inline in the chat content area.
- Scoped to the failed action - clicking "Try again" retries only that action.
- Does not restart Exec or dismiss to home.

**Global recovery** (`ExecRecovery.tsx`, Exec itself is unhealthy):
```
Exec needs to restart.

Restart Exec to continue.
Your projects and files are safe.

[Restart Exec]  [Quit Exec]
```
- Full-area overlay (z-40, `bg-background/90`).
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

`Restart Exec` must call `restartExec()` from `apps/desktop/ui/shared/ipc.ts`.
This invokes the Tauri controlled relaunch path, which runs exit teardown (process group termination) before relaunching.

`Quit Exec` must call `quitExec()` from `apps/desktop/ui/shared/ipc.ts`.
This invokes the Tauri controlled exit path, which runs exit teardown before exiting.

**Do not** use `window.close()`, `process.exit()`, or any path that skips the Tauri exit handler.
Skipping the handler leaves supervised child processes running.

## Onboarding and Auth Navigation

**"Continue to Exec" must advance the wizard automatically.**
When the user completes sign-in and clicks "Continue to Exec" in the SuccessCard, the wizard advances to step 1 immediately.
The user must not have to click a second "Next" button.

**After completing onboarding, land on the Exec Console home page.**
Call `openExecConsole('home')` - not `openExecConsole('live')`.
The 'live' route auto-creates an untitled thread when no session exists.
The 'home' route shows the proper new-user landing surface.

**After auth window sign-in, land on the Exec Console home page.**
Same rule as above. The returning user should see their home, not an empty voice session.

## Operation Progress Copy

Progress messages shown in `ProgressModal` come from the operation's `message` field.
These are set in the Rust operation handlers and must use plain language.

Good: "Cloning repository...", "Setting up project...", "Registering folder..."
Bad: "Running git clone with --recurse-submodules", "Executing scaffold pipeline"

The phase field (shown below the progress bar) shows the internal phase name with underscores replaced by spaces.
This is acceptable because it is small, secondary, and technical context that developers expect.

## Error Banners

Use the Astryx `Banner` component from `@astryxdesign/core/Banner`.
Do not build custom error divs with raw Tailwind classes for user-visible errors.

```tsx
<Banner
  status="error"
  title="Couldn't complete that action"
  description={specificMessage}
  container="card"
  isDismissable
  onDismiss={() => clearError()}
/>
```

For recoverable errors where a retry is available, add an action:
```tsx
<Banner
  status="error"
  title="Couldn't open this conversation"
  description="Try opening it again."
  endContent={<Button label="Try again" onClick={retry} />}
/>
```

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
