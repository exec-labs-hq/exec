# Isolated desktop QA startup RCA

Investigation: 2026-10-14, macOS 26.5.2 (25F84), Apple Silicon.

## Reported failure

`EXEC_DEV_QA_ATTACH=1 make dev` created a virtual display, then exited with
`QA window placement failed (-1)`. No dev process was running at investigation
start. The earlier agent's computer-use edits were absent. Existing release-QA
profile changes and the rest of the dirty working tree were preserved.

## Proven display failure

The same command reproduced the failure. Temporary diagnostics inside the
actual placement callback recorded:

```
placement main=1 display=110 screens=1
screen id=1 frame={{0, 0}, {1512, 982}}
target absent
```

This proves the callback was on the main thread and the requested AppKit screen
was absent. It rules out the window-size branch for this reproduction. The old
`-1` combined absent-screen, null-window and oversized-window conditions.

A bounded placement wait alone still failed after five seconds. Display
creation diagnostics then recorded:

```
applySettings=true id=113 active=0 online=1 mirror=1
bounds=(0,0) 1512x982
```

The display existed but mirrored physical display 1. Its positive bounds were
not evidence of an independent screen. A standalone Objective-C probe using the
same descriptor reproduced this state with display 114 after three seconds.

The same descriptor plus a targeted session-only unmirror transaction produced:

```
display=116 begin=0 configure=0 complete=0
active=1 online=1 mirror=0 bounds=(1512,0) 1920x1080
NSScreen: id=1 and id=116
```

A different serial also came up extended. That supports identity-dependent OS
configuration, but the investigation did not inspect the persisted preference
responsible or establish who originally enabled mirroring. The proven fault is
accepting a mirrored virtual display as an isolated screen.

An immediate unmirror during app creation returned `kCGErrorCannotComplete`
(1001). Preparation therefore runs through short main-thread callbacks from a
worker with a fixed five-second deadline. QA and normal Computer use now share
this lifecycle, so both repair the owned virtual screen. Only that temporary
configuration status is retried. There is no sleep on the main thread.

## Proven activation failure

After display repair, status and capture passed, but input failed with `-21`.
Temporary native diagnostics recorded:

```
active=1 foreground=<Exec PID> self=<same Exec PID> key=0 main=0
```

Making the two windows nonfocusable alone did not fix application activation.
The installed Tao 0.35.3 source has a separate launch request:
`AppState::launched` calls `activateIgnoringOtherApps`, with the flag defaulting
to true in `AuxDelegateState`. The installed Tauri runtime exposes no macOS
override for that flag through `RuntimeInitArgs`.

A temporary method trace also recorded the later route:
`Tauri window show -> Tao set_visible -> make_key_and_order_front_sync ->
NSWindow.makeKeyAndOrderFront`. Auth session notifications use that show path.
Skipping the explicit `set_focus()` call was therefore insufficient.

QA now installs process-local no-op implementations for the two public
NSApplication activation requests before constructing Tauri, and keeps both QA
windows nonfocusable. Ordinary development and ordinary release builds do not
install this policy. The existing foreground, pointer and inactive-app input
checks remain unchanged.

## Regression evidence

- Native placement test: old code returned `-1` for an empty AppKit screen list;
  the test expected pending status `-4` and failed. It passes after the change.
- Display readiness test: old geometry retained a ready 1512x982 size without
  valid live bounds and failed. The changed helper clears virtual size and all
  four display tests pass.
- Activation test: both real public dispatches reach recorders in its normal
  control case. Without the QA guard they still reached the recorders and the
  test failed (`2` versus `0`). With the guard neither reaches them. No real
  activation is invoked by this test.
- Under full parallel verification, both initial native harnesses exceeded their
  five-second executable deadline. The harnesses now stub unrelated foreground
  and pointer queries and allocate an uninitialized application solely for
  recorder dispatch. They do not initialize a real WindowServer client. The
  deadline and assertions are unchanged.
- Rust retry tests cover pending then ready, terminal errors without retry,
  deadline exhaustion, and native dispatch errors.

## Acceptance

The original command ran with display 122, a visible Console entirely contained
on its 1920x1080 virtual screen. Actual screenshots verified Search opening,
the full `isolated-qa-check` search query, and movement of the General Settings
scroll pane. Each action passed the existing foreground and pointer invariants.
No agent task was submitted and no account setting was changed.

A controlled fixture then restored the original virtual identity to a mirrored
session configuration (display 123: `active=0`, `mirror=1`, one AppKit screen).
The original command created display 124 initially reporting 1512x982 at (0,0),
then successfully served a visible, contained 1920x1080 Console on display 124.
The first click after startup/auth refresh succeeded and screenshots confirmed
Search opening. This proves the repair handles the reported mirrored state,
as well as the already-extended state. The owned dev stacks were stopped after
testing; the physical display and Docker infrastructure were left running.

The full verification run was stopped at the user's request. Before it stopped,
the unrelated Studio UI gate reported eight fixture failures
(`render result has unexpected key nodes`); the initial native QA harnesses also
timed out and were corrected as described above. No complete-suite pass is claimed.
All subsequent testing was restricted to changed files: 23 Rust tests and two
native Objective-C regressions passed. Rust test compilation took about six to
eleven seconds; the focused tests themselves completed in under three seconds.

## Scope and limits

The shared lifecycle changes only the owned virtual display's mirror state,
for the current login session. No physical display mode, origin or permanent setting is configured.
Missing AppKit screens are retried separately from terminal placement failures.
An inactive or mirrored virtual display is never served as ready.

This isolates Exec's own Console/auth windows. It does not isolate other apps,
OS dialogs or an intentional human request to activate Exec. Those remain
subject to the existing fail-closed checks. The virtual display API is private;
new macOS versions still need visual acceptance.

The creation helper was extracted from the oversized display manager; every
new or modified implementation file is under 300 lines. All temporary native
logging, observers and tracing hooks were removed.

## Audit of the earlier attempt

At investigation start, the listed earlier edits to `computer/state.rs`,
`computer/agent.rs` and `Makefile` were absent, with empty diffs. The later
Computer use follow-up adds the separately described changes to `agent.rs`. There is no nonzero-origin requirement,
main-thread readiness sleep or additional `dispatch_sync` placement wrapper.
No remnants of those edits needed removal. Other pre-existing working-tree
changes were preserved.

The retained shared geometry check prevents a mirrored or inactive virtual
display from passing the existing size-based readiness check. Ordinary Computer use now shares QA's bounded display preparation. Its existing
global input model is retained, with added readiness checks. It does not gain
QA's app-local input isolation.

The extracted constructor uses `u32` mode dimensions. A read-only runtime method
encoding probe on this machine returned `@32@0:8I16I20d24` for
`CGVirtualDisplayMode.initWithWidth:height:refreshRate:`. The two `I` arguments
are unsigned 32-bit integers, confirming the native signature directly. The
extraction keeps the previously oversized display manager below 300 lines.

## References

- [Apple: disabling display mirroring](https://developer.apple.com/documentation/coregraphics/cgconfiguredisplaymirrorofdisplay%28_%3A_%3A_%3A%29?changes=__5&language=objc).
- [Apple: Accessory activation policy permits activation](https://developer.apple.com/documentation/appkit/nsapplication/activationpolicy-swift.enum/accessory?language=objc).
- [Chromium's virtual-display API declarations](https://chromium.googlesource.com/chromium/src/+/HEAD/ui/display/mac/test/virtual_display_util_mac.mm).

## Computer use follow-up audit

The follow-up audited the actual registered `computer_*` tool path. Eight
regression cases failed before the fix: primary-display input, unready-display
input, primary capture, invalidated geometry replaced by positive live bounds,
capture using stale stored bounds, a mirrored display never extended, a primary
fallback accepted during startup, and unsafe return-to-sandbox geometry.

The fixes are at the shared boundaries:

- `lifecycle.rs` prepares the owned virtual display on the main thread and waits
  off-main. It retries only temporary configuration failures, refuses physical
  fallback, and releases the display when acquisition fails. QA uses this same
  function instead of a separate preparation implementation.
- `capture.rs` requires ready virtual geometry and a live active non-mirrored
  display. It no longer restores invalidated geometry from raw or stale bounds.
  Both the agent frame and Console mirror use this boundary.
- `agent.rs` validates display readiness before input and between typed
  characters. Startup acquires the display before launching an app and publishes
  an active session only after placement succeeds. Named keys recheck readiness
  after application activation.
- Returning control refuses invalid display geometry and failed placement.
  Takeover and return run on Tauri's worker path and use the existing bounded
  window mover; the unbounded AppleScript invocations were removed.

A final runtime fixture restored the mirrored identity (display 125:
`active=0 mirror=1`, physical-sized bounds). The original command started display
126 with the same initial mirrored bounds. The shared lifecycle then served a
visible, contained 1920x1080 Console. A Search click passed the foreground/pointer
checks and subsequent screenshots confirmed the opened modal. The owned stack
was stopped afterward.

The positive controls accept an independent ready virtual display at origin
(0,0) and preserve its valid capture region. No nonzero-origin heuristic exists.

Generic Computer use still posts to macOS's global HID stream and activates its
target application. The directed-input C0 helpers remain experimental and are
not connected to production tools. The audit therefore does not certify generic
Computer use for simultaneous, interference-free use alongside a human. It also
does not claim that a preflight check makes OS focus changes atomic. QA's
app-local input path is the one actually verified to preserve foreground and
pointer state. Future OS/private-API changes can still fail; these regressions
cover the concrete failures reproduced here rather than promising universal
future compatibility.

## Session cancellation and control audit

A second pass traced the actual input, UI control and frame publication paths.
Failure-before-fix checks reproduced stale actions becoming authorized again
following takeover/return or close/reopen, mouse-down continuing after a
cancelled movement, cancellation being lost after a press, unbounded action
admission, and frames publishing after close/reopen. They also reproduced
case-sensitive `.app` suffix handling in the app restriction and focus checks.
UI tests reproduced failed returns showing agent control, late telemetry
clearing takeover, and failed control requests providing no visible error.
Window readback tests reproduced accepting an acknowledgement without bounds
and rejecting a valid snapped position inside the owned display.

The session now keeps target, takeover and revision under one mutex. Open,
close, takeover and return invalidate earlier revisions. Queued and in-flight
input retains its original revision. Conditional open and return commits refuse
concurrent control changes. Native effects serialize off-main; agent admission
expires after five seconds, while human controls allow up to twenty seconds to
drain an existing bounded operation. Close releases an idle display even when a
late control request changed its revision. Failed opens release their display.

Mouse movement and each new press check cancellation. Press/release events are
allocated together, and an already posted press receives its release before
cancellation is returned. Close and takeover revoke first, then drain input
before moving windows or removing the display. Foreground activation is checked
against the revision before and after the native call. These checks cannot make
WindowServer focus changes atomic with global HID delivery.

Placement reads back actual position and size. Oversized windows are fitted
before placement; success requires full containment in the owned display.
Snapping within that display is accepted. Applications that refuse the requested
size or position fail closed. Placement retries and subprocesses share one
five-second deadline. The actual generated AppleScript compiles, and its sizing
statements were executed with oversized and already fitting values without
accessing an application.

The mirror and tool response share a publication guard that discards a capture
if its session revision or display geometry changed. The UI keeps human control
until native confirmation, ignores action telemetry during takeover, and shows
failed control requests in an alert.

Final scoped verification passed: 47 Rust tests, five UI tests across two files,
and two native QA tests. The Rust test binary compiled successfully, the actual
placement script compiled, and the touched-file diff check passed. No full suite
was rerun. This pass does not certify
native application input end to end: it deliberately did not activate a person's
apps or move their pointer. The earlier isolated-QA runtime verification remains
separate. Generic Computer use still has a shared foreground, keyboard and mouse;
application-name focus checks do not identify a human's second window in the
same application. Background isolation requires validated per-window delivery,
which these changes do not claim to provide.
