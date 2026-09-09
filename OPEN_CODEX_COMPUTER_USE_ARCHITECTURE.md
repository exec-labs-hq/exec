# Open Computer Use architecture

This is an end-to-end architecture guide for [`iFurySt/open-codex-computer-use`](https://github.com/iFurySt/open-codex-computer-use).

It describes upstream commit [`2b49e7a`](https://github.com/iFurySt/open-codex-computer-use/tree/2b49e7a3026932c492dec7e326c848ea2de6567f), the v0.3.4 release snapshot from 2026-09-08.

## Executive summary

Open Computer Use is a local Computer Use implementation exposed as an MCP server.

It is not a browser application, a WebSocket or HTTP server, a browser-extension or CDP client, an OpenAI SDK client, a model runner, or an autonomous agent loop.

Codex, Claude Code, Gemini CLI, or another MCP host owns the model conversation, planning, streaming, user-facing approvals, and the decision to call a tool.

Open Computer Use receives a local JSON-RPC tool call over stdio, observes or operates a native application, and returns a text accessibility snapshot plus an optional PNG image.

On macOS, the important architectural decision is that the actual native work normally runs inside `Open Computer Use.app`, not inside the terminal, Node launcher, or MCP host.

That `.app` identity is what receives the user-granted Accessibility and Screen Recording permissions.

The other important decision is that the visible cursor is normally a software overlay, not the macOS hardware pointer.

The default action paths target an accessibility element or the target process directly, so the user's pointer and foreground application usually remain untouched.

## Evidence and confidence

This guide was produced from a source checkout of the pinned upstream commit and from DeepWiki MCP.

DeepWiki's repository structure listed Overview, Core Architecture, Software Cursor Overlay, Integration and Distribution, Testing and Quality, and Security and Supply Chain as its primary topics.

DeepWiki's architecture answers were used as a cross-check, while the linked source at the pinned commit is the authority where they differ.

The older lowercase DeepWiki repository spelling initially reported no index, while the canonical `iFurySt/open-codex-computer-use` spelling returned the current wiki.

This is an implementation reading, not a claim that every native path has been exercised on this Mac or every supported macOS release.

## System boundaries

```text
User
  |
  v
MCP host and model, for example Codex, Claude Code, or Gemini CLI
  |  - owns conversation, planning, approval UX, and tool-selection policy
  |  - starts a local child process and speaks MCP over stdio
  v
open-computer-use
  |  - owns only local observation and native UI actions
  v
Native desktop application
```

The host is responsible for deciding whether an action is appropriate.

The server instructions tell an agent to ask before destructive or externally visible actions, but that is guidance for the host/model, not an enforced per-action approval system in this repository.

The project has no TCP or HTTP listener for the MCP service.

It does not upload screenshots, accessibility trees, or input text itself.

An MCP host can of course send a returned screenshot to its model service, which is outside this repository's process boundary.

## Repository map

| Area | Role in the architecture |
| --- | --- |
| `packages/OpenComputerUseKit` | macOS core library for MCP, app discovery, accessibility snapshots, capture, input, the software cursor, SkyLight support, and fixture support. |
| `apps/OpenComputerUse` | macOS executable, hidden app-agent runtime, local socket proxy, and native permission-onboarding UI. |
| `apps/OpenComputerUseFixture` | Deterministic GUI fixture used only for safe, repeatable verification. |
| `apps/OpenComputerUseSmokeSuite` | End-to-end runner that starts the fixture and makes real MCP calls. |
| `apps/OpenComputerUseLinux` | Independent Go runtime with an embedded Python AT-SPI bridge. |
| `apps/OpenComputerUseWindows` | Independent Go runtime with an embedded PowerShell UI Automation bridge. |
| `experiments/CursorMotion` | Cursor-motion research application, not required by the production MCP path. |
| `experiments/StandaloneCursor` | Separate cursor viewer and reverse-engineering comparison environment, not required by the production MCP path. |
| `scripts/` | Native builds, npm packaging, host installers, stress and smoke workflows, and reverse-engineering helpers. |
| `skills/open-computer-use` | Lightweight installable host skill with usage and troubleshooting references. |
| `plugins/open-computer-use` | Codex plugin integration metadata. |

The Swift target graph is deliberately simple.

```text
OpenComputerUseKit
  ^             ^                ^
  |             |                |
OpenComputerUse Fixture    SmokeSuite

StandaloneCursorSupport <- StandaloneCursor
CursorMotion is a separate experiment
```

The production macOS automation path is the first branch of this graph.

The experiments help refine how the visual cursor behaves but do not execute agent actions.

## Installation and executable selection

The npm package is a thin platform launcher around prebuilt native artifacts.

At launch, the generated Node wrapper selects a bundled executable by `process.platform` and `process.arch` and passes through stdin, stdout, and command-line arguments.

```text
npm global package
  |
  +-- bin/open-computer-use, ocu, and compatibility aliases
  |
  +-- macOS: dist/Open Computer Use.app/Contents/MacOS/OpenComputerUse
  +-- Linux: dist/linux/<arm64|amd64>/open-computer-use
  +-- Windows: dist/windows/<arm64|amd64>/open-computer-use.exe
```

On macOS, this does not mean the spawned executable itself should do the privileged work.

It normally forwards automation requests to a separately LaunchServices-started instance of the bundled application, as described below.

## MCP contract

The public transport is newline-delimited JSON-RPC 2.0 on stdio.

There is no WebSocket in Open Computer Use's MCP implementation.

`StdioMCPServer` reads one non-empty JSON line, handles it synchronously, and emits one JSON response line when the method has a response.

The server implements these MCP methods.

| Method | Result |
| --- | --- |
| `initialize` | Returns protocol version `2025-03-26`, server identity, tool capability, and usage instructions. |
| `notifications/initialized` | Accepted with no response. |
| `ping` | Returns an empty result. |
| `tools/list` | Returns the nine tool schemas. |
| `tools/call` | Dispatches a named tool with its arguments. |
| `notifications/turn-ended` | Resets the in-process visual cursor and returns no response. |

The nine tools are:

```text
list_apps
get_app_state
click
perform_secondary_action
scroll
drag
type_text
press_key
set_value
```

Every tool result is an MCP result object with `content` and `isError`.

An observation or successful post-action refresh returns a text item first and, when capture worked, an image item shaped as `{ type: "image", data: <base64 PNG>, mimeType: "image/png" }`.

The dispatcher parses tool arguments and calls `ComputerUseService`, which owns the macOS behavior and the snapshot cache.

## macOS process architecture

### Why there is an app-agent proxy

macOS TCC permissions are meaningful in the identity of the process requesting Accessibility or screen capture.

An arbitrary shell, Node process, or IDE would therefore be the wrong and unstable identity for a packaged tool.

Open Computer Use moves the privileged work into a discoverable `.app` bundle with a stable bundle identifier, `com.ifuryst.opencomputeruse`.

The outer CLI preserves the normal stdio MCP interface, while an internal local socket carries requests to that app process.

```text
MCP host
  |
  | JSON-RPC lines on child stdin/stdout
  v
Node launcher, when installed from npm
  |
  v
OpenComputerUse executable invoked from the app bundle
  |
  | finds a valid Open Computer Use.app
  | reuses or LaunchServices-starts its agent with activates=false
  v
per-user Unix-domain socket in NSTemporaryDirectory
  |
  | { kind: "mcp", line, environment: OPEN_COMPUTER_USE_* only }
  v
Open Computer Use.app app-agent, AppKit accessory application
  |
  v
StdioMCPServer.handle(line:)
  |
  v
ComputerUseToolDispatcher -> ComputerUseService -> macOS frameworks
  |
  v
response follows the same socket back to the host's stdout
```

The proxy is used for `mcp`, `doctor`, `list-apps`, `snapshot`, and `call` when a valid application bundle is available and `OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY` is not enabled.

`turn-ended`, help, and version do not need that proxy.

The LaunchServices-created agent is an `.accessory` AppKit application, so it does not behave like a normal foreground Dock application.

The packaged app is built with `LSUIElement`, which keeps it out of the normal Dock and app-switcher presentation while still allowing its onboarding or overlay windows when needed.

The app instance detects that it was launched by LaunchServices and does not proxy recursively.

### Local socket details

The socket is Unix-domain, local to the current user's temporary directory, and chmodded to `0600` after binding.

The listener accepts `agentInfo`, `terminate`, `mcp`, and `cli` request kinds.

The proxy verifies a reused agent belongs to the current application bundle and restarts a stale one.

An optional `OPEN_COMPUTER_USE_AGENT_SOCKET_NAMESPACE` is converted to a digest-based socket file name, preventing isolated installations from sharing the legacy default socket.

Only environment variables whose names start with `OPEN_COMPUTER_USE_` are forwarded from the caller to the agent.

The app serializes the temporary environment override with an `NSLock`, restores the prior values afterward, and does not forward the caller's complete environment.

This gives useful per-call switches, such as cursor or click-method settings, without making the socket a general remote-execution channel.

The socket is not a full authentication or session-approval protocol.

Its principal protection is that it is local and permissioned to the invoking macOS user.

### Main-thread model

The visual cursor requires an AppKit event loop.

When the visual cursor is enabled, `MCPAppRuntime` keeps that loop on the main thread and processes standard input on a detached background thread.

The app-agent always has an AppKit run loop and serves each socket connection on a detached thread.

This split lets a synchronous MCP request animate an AppKit overlay without making the outer MCP transport a GUI protocol.

## Permission and onboarding path

```text
open-computer-use doctor, or bare open-computer-use
  |
  v
PermissionDiagnostics.current()
  |
  +-- AXIsProcessTrusted() for Accessibility
  +-- CGPreflightScreenCaptureAccess() for Screen Recording
  +-- read-only lookup of matching persistent TCC client records
  |
  +-- both usable -> print/continue
  |
  `-- something missing -> native onboarding app
                              |
                              +-- opens the relevant System Settings pane
                              +-- requests the Accessibility prompt where appropriate
                              +-- shows step guidance
                              `-- polls every 250 ms and closes when complete
```

The permission UI is an on-demand native AppKit window, not a permanent control console.

It runs as an accessory application and uses the packaged app's branding and identity.

The logic combines the current process's preflight result with read-only persisted TCC records for relevant bundle and path identities.

That avoids an installed app and a launcher process disagreeing about a permission that macOS has already recorded.

The product documentation asks the user to grant both Accessibility and Screen Recording on macOS 14 or later.

There is an important implementation nuance.

`SnapshotBuilder` hard-fails when Accessibility is missing, while ScreenCaptureKit failure is caught by the capture attempt and can yield a valid text tree with no PNG image instead of a hard error.

Therefore, Screen Recording is required for the intended complete visual state, but absence or failure may be observed as an image-less result.

## App discovery and safety gate

`list_apps` combines user-facing running applications from `NSWorkspace` with Spotlight metadata from standard application folders.

The response shows all suitable running apps and up to ten recently used, non-running apps, ordered with the frontmost/running apps first.

The recent-app portion uses system usage metadata, including last-used and use-count information.

For a tool call with an `app` argument, app resolution does the following.

```text
app name or bundle identifier
  |
  +-- direct sensitive bundle identifier -> deny
  |
  +-- find a matching running app -> use it
  |
  `-- not running -> ask macOS to launch it, then poll for a match
```

The code hard-denies known password-manager bundle identifiers for 1Password, Bitwarden, Dashlane, LastPass, NordPass, and Proton Pass.

Name-based resolution excludes those apps, while a direct blocked bundle identifier returns a permission-denied error.

This is a narrow denylist, not a comprehensive safety policy.

Current source explicitly does not implement a session-approval flow, dynamic application policy, or universal protection for sensitive apps.

## Observation path: `get_app_state`

The state model deliberately combines semantics and pixels.

The semantic accessibility tree is better for discovering controls and their action names.

The window screenshot helps the model understand visual state that does not appear in the tree.

```text
get_app_state(app)
  |
  v
resolve a running application and PID
  |
  v
require Accessibility trust
  |
  v
AXUIElementCreateApplication(pid)
  |
  +-- enable best-effort AX modes for Chromium/Electron
  +-- find a usable, non-minimized AXWindow
  |
  v
CGWindowListCopyWindowInfo(on-screen windows)
  |
  +-- select a matching window by target PID, title, layer, area, and z-order
  |
  v
ScreenCaptureKit desktop-independent single-window capture
  |
  +-- screenshot excludes the real cursor
  +-- encoder bounds dimensions and PNG size
  |
  v
render AX tree and store element_index -> live AXUIElement/frame mapping
  |
  v
return rendered tree text + optional base64 PNG
```

The default tree budget is 1,200 nodes at a maximum depth of 64, and the default text limit is 500 characters.

`get_app_state` and the CLI `snapshot` command can override those budgets.

The renderer removes unhelpful generic wrappers and noise while preserving actionable controls, Web areas, links, Finder-like visible children, and useful secondary actions.

The renderer's sequential `element_index` values are not durable identifiers.

They are valid only against the service's current in-memory snapshot map.

The MCP instructions therefore ask a host to call `get_app_state` at least once per assistant turn before acting.

The CLI sequence form, `call --calls`, intentionally uses one `ComputerUseService` instance so a later operation can reuse the earlier snapshot and its indices.

### Screenshot selection, encoding, and bounds

The capture path requires an on-screen `CGWindow` owned by the selected PID and normally prefers a layer-zero window with enough area.

It uses `SCContentFilter(desktopIndependentWindow:)` and `SCScreenshotManager.captureImage`, not a whole-desktop screenshot.

The capture configuration sets `showsCursor = false`, so the native hardware pointer is not baked into the image.

The encoder starts from the captured PNG and adaptively scales it toward a largest dimension of 1,280 pixels and a nominal 900 KB budget, never going below a 0.25 scale factor during its resizing attempts.

The asynchronous ScreenCaptureKit request has a five-second timeout.

Images remain in memory until the MCP result is constructed.

### The focus caveat

The normal snapshot path is not guaranteed to be non-intrusive.

If the app lacks a resolvable visible window, recovery can unhide it, activate all its windows, invoke `open -b`, unminimize it, raise it, and mark a window main or focused before trying again.

That is useful for obtaining a real, usable snapshot but can change what the user sees.

The stricter `sky_click` post-action refresh disables this recovery so it does not violate the method's no-focus-stealing boundary.

## Coordinate systems

The implementation uses three related coordinate systems.

| Coordinate system | Used for | Important detail |
| --- | --- | --- |
| Screenshot pixels | Agent-provided `click(x, y)` and `drag` points. | May be Retina-scaled or reduced by PNG bounding. |
| Window-relative logical points | AX frames and rendered `Frame` values. | Origin is the target window's top-left corner. |
| Quartz global screen points | Input delivery and `CGWindow` bounds. | Uses macOS's y-down screen-state orientation. |
| AppKit global points | Software overlay placement. | Uses AppKit's y-up global orientation and differs per display. |

The captured PNG's actual pixel dimensions are divided by the target logical window bounds to undo Retina scale and any result downscaling.

The resulting window point is added to the `CGWindow` origin to produce the global point delivered to the target process.

For the overlay only, the code finds the matching display, maps `CGDisplayBounds` to `NSScreen.frame`, and flips that display-local y coordinate to AppKit's global coordinate space.

This last conversion is why the visible overlay can line up with a targeted input event on a mixed-DPI, multi-display desktop while the input event remains in Quartz coordinates.

## Action path

All actions take an `app` and operate from a cached snapshot when available.

If no cached snapshot is available, the service refreshes one, but a host should still explicitly obtain fresh state before acting because the UI may have changed.

Most successful actions refresh the target state and return that new tree and optional screenshot as their result.

```text
tool action
  |
  +-- resolve element_index or screenshot pixel coordinate using the snapshot
  +-- calculate a window-relative point and a Quartz global point
  +-- for click/set_value, animate the separate software cursor to the point
  +-- perform the requested semantic or directed input operation
  `-- refresh snapshot and return the new state
```

The service makes physical pointer movement an explicit opt-in boundary.

The detailed action behavior is below.

| Tool | Primary behavior | Fallback or constraint |
| --- | --- | --- |
| `click` | Uses an AX list selection, `AXPress`, `AXConfirm`, `AXOpen`, descendants, and local AX hit testing in `auto` mode. | If AX cannot handle it, uses directed PID events unless global input was explicitly enabled. |
| `perform_secondary_action` | Invokes the chosen raw accessibility action on the indexed element. | Rejects an unknown or ambiguous action name. |
| `scroll` | Uses an `AXScroll*ByPage` action where available. | Sends a directed scroll event at the target element if needed. |
| `drag` | Creates a directed mouse move/down/ten drag samples/up sequence. | A global route is available only behind the physical-pointer opt-in. |
| `type_text` | Appends through the focused element's settable `AXValue` when possible. | Otherwise requires a focused editable element and sends grapheme-safe Unicode key events to the target PID. |
| `press_key` | Parses xdotool-style key notation and posts key down/up events, including modifiers, to the target PID. | Depends on the target process accepting directed events. |
| `set_value` | Validates `AXValue` is settable and writes it through Accessibility. | Does not silently replace the operation with keyboard typing. |

`type_text` chunks Unicode by extended grapheme cluster rather than by raw UTF-16 unit, which avoids splitting emoji, composed characters, and some non-English text while constructing `CGEvent` Unicode strings.

### Click method matrix

`click_method` is an Open Computer Use extension with five values.

| Method | Delivery | Hardware cursor and foreground impact | Fallback behavior |
| --- | --- | --- | --- |
| `auto` | Semantic AX first, then PID-targeted Quartz event. | Normally does not move the pointer or intentionally change frontmost app. | If the global opt-in env var is set, the automatic non-AX fallback may use global HID input. |
| `accessibility` | AX only and requires `element_index`. | Does not use the physical pointer. | Fails when AX cannot invoke the element. |
| `app_post` | Public Quartz `CGEvent.postToPid(targetPID)`. | Intended to leave global pointer and foreground app alone, but acceptance is application-dependent. | Explicit mode fails rather than changing method. |
| `sky_click` | macOS private-SPI plus directed event recipe for difficult Chromium/Catalyst cases. | Designed to keep the physical pointer and WindowServer frontmost app unchanged. | Explicit mode fails closed. |
| `global` | System-level HID event tap. | Moves the real pointer and can change focus. | Requires `OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS=1`. |

`sky_click` is never selected by `auto`.

Explicit `accessibility`, `app_post`, `sky_click`, and `global` choices do not silently switch to another method if they fail.

This preserves the caller's requested non-intrusion boundary.

## The cursor in the background on macOS

The phrase "background cursor" describes two independent mechanisms that should not be conflated.

```text
Visual feedback path                       Actual action path
--------------------                       ------------------
SoftwareCursorOverlay                      AX action or event to target PID
transparent NSPanel                        no normal hardware-pointer movement
animated synthetic pointer                 target app receives semantic/input action
ordered above target window                foreground app normally remains active
```

### 1. The visible cursor is a click-through overlay

For `click` and `set_value`, the service asks `SoftwareCursorOverlay` to visually move to the selected target.

The overlay is a 126 by 126 transparent, borderless `NSPanel` with the `.nonactivatingPanel` style.

It is clear, shadowless, non-opaque, and configured with `ignoresMouseEvents = true`.

It joins all Spaces, is available as a full-screen auxiliary window, is stationary, and is ignored by window cycling.

`CursorPanel` also refuses to become key or main.

So it cannot take keyboard focus, consume a click, or become a foreground application solely because it is being displayed.

The panel is not simply set to a global floating level.

It uses the captured target `CGWindowID` and layer, chooses the equivalent `NSWindow.Level`, and orders itself immediately above that target window.

During animation, it rechecks that the target window still exists and reasserts the relative ordering.

This reduces the chance that the indicator is drawn above unrelated foreground work.

If a foreground window fully covers the target, target-relative ordering means the overlay should be covered too, rather than painting an indicator on top of the user's active work.

### 2. The overlay has its own motion and render state

The overlay starts at a synthetic origin for the first action of a turn or from the previous visible tip for a following action.

It chooses a heading-aware curved candidate path that favors staying within visible display bounds and, when possible, traveling over the target window.

The runtime uses spring progress and a separate visual-dynamics state rather than just moving an image along a Bezier curve.

That separate state tracks the visible tip, heading, body lag, fog offset, fog scale, and click-pulse state.

At a click, it pulses visually and then settles to a small anchored idle rotation.

At `set_value`, it settles without a click pulse.

The overlay remains visible for 30 seconds after an interaction so consecutive calls appear continuous.

It immediately hides and clears its remembered position on `notifications/turn-ended` or the CLI's distributed `turn-ended` notification.

`OPEN_COMPUTER_USE_VISUAL_CURSOR=0` disables this visual feature.

The overlay's animation is choreography only.

It is not the mechanism that delivers mouse input.

### 3. Default background input uses semantics or a target PID

When the target control exposes the appropriate Accessibility operation, an AX action can operate it without physically moving a mouse.

If raw mouse input is needed, `InputSimulation` creates Quartz events and calls `postToPid(targetPID)`.

The targeted public path creates a move/down/up sequence for a click, a line-wheel event for scrolling, or a move/down/ten drag samples/up sequence for a drag.

Keyboard events for typing and key presses are also posted to the target PID.

This is a best-effort delivery mechanism, not a macOS guarantee that every application will accept background events.

The dedicated `global` mode instead sends events to `.cghidEventTap` and therefore moves the actual pointer.

It is guarded before any visual or input effect by `OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS=1`.

### 4. `sky_click` is the Chromium/Catalyst special case

Some applications, especially Chromium-family or Catalyst targets, need a more specific event recipe for a background click.

This is exposed only as explicit `click_method=sky_click`.

```text
fresh snapshot
  |
  +-- require finite coordinates and a point inside the window bounds
  +-- verify the CGWindowID is still on-screen and owned by target PID
  +-- dynamically resolve required private SkyLight symbols
  |
  +-- target already frontmost -> no synthetic focus state needed
  |
  `-- otherwise -> mark only target app/window synthetic-active
                       |
                       v
target mouse move
  -> off-window primer down/up at (-1, -1)
  -> real target down/up, once or twice
  -> wait briefly for delivery
  -> revoke only target synthetic-active state
```

The implementation dynamically loads these undocumented APIs rather than linking a declared public API: `SLEventPostToPid`, `SLEventSetIntegerValueField`, `CGEventSetWindowLocation`, `SLPSPostEventRecordTo`, and `GetProcessForPID`.

It stamps private event fields for the target PID, target window, window-local location, gesture phase, click state, and click group.

Each recipe event is posted by both the private SkyLight PID route and public `CGEvent.postToPid` route.

The synthetic-focus record targets only the background target app.

It deliberately does not send a defocus record to the true foreground application.

The mode is limited to left single- and double-clicks and to a current on-screen target window in the applicable Space.

It fails closed if the private symbols are unavailable, the window is stale, the window/PID relation changed, or synthetic focus cannot be set up.

It never falls through to the global pointer path.

The repository's opt-in live test covers a Chrome target with a foreground cover application and asserts one target click while the foreground PID, active/key state, first responder, activation-loss counts, z-order, and hardware pointer location remain unchanged.

That is strong regression evidence for its intended environment, not a forward compatibility promise from Apple.

### Why this can work while the user does something else

```text
User is working in App A, the actual foreground app.

Agent needs to click App B in the background.
  |
  +-- AX control available
  |     `-- perform AX action on B, no pointer movement
  |
  +-- B accepts public directed events
  |     `-- post event to B's PID, not to the HID event tap
  |
  `-- B needs explicit Chromium/Catalyst support
        `-- use sky_click: temporary B-only synthetic-active state plus directed recipe

Separately, display a click-through visual cursor above B's window.

App A remains the actual frontmost app under the intended background paths.
```

The qualification matters.

The background promise applies to the directed action route, not automatically to every observation refresh or every native application.

A normal snapshot can activate or raise an application to recover a window, and some target applications may ignore directed input.

## State and lifetime model

The service keeps `snapshotsByApp` only in process memory.

It indexes the same snapshot under the caller's query, resolved app name, and bundle identifier.

Each snapshot carries the selected app PID, target window title and bounds, target `CGWindowID` and layer, screenshot bytes, rendered tree, focused element, selected text, and the private map of indices to live AX elements.

The service has no database, background queue, persistent task history, durable element identity, or replay journal.

Restarting the MCP or app-agent process discards the cache and requires a new `get_app_state` call.

The visual cursor has a separate process-local lifetime and is reset at the end of the host turn.

## Cross-platform implementation boundary

All supported platforms aim to expose the same nine MCP tools and similar text/image result shape.

They are not one portable core with a common native automation implementation.

| Platform | Native implementation | Important limits |
| --- | --- | --- |
| macOS | Swift, AppKit, Accessibility AX APIs, ScreenCaptureKit, Quartz events, optional private SkyLight, and a packaged app-agent. | Only platform with app-scoped TCC proxy, visual cursor overlay, and `sky_click`. |
| Windows | Standalone Go MCP runtime that invokes an embedded PowerShell bridge using .NET UI Automation and Win32 fallbacks. | Rejects `sky_click` and global mouse mode. |
| Linux | Standalone Go MCP runtime that invokes an embedded Python bridge using AT-SPI2 and optional GDK facilities. | Requires a logged-in desktop D-Bus session, and mouse/keyboard synthesis is best-effort, particularly on Wayland. |

Neither Windows nor Linux has an equivalent macOS `.app` agent, app-scoped TCC identity, Unix-socket proxy, or software cursor overlay.

Linux rejects `app_post` and `sky_click`, while allowing its explicit global fallback only with the same environment opt-in.

Windows supports its own `app_post` meaning through window-message-oriented fallback behavior rather than macOS's Quartz PID delivery.

## Verification architecture

The repository distinguishes deterministic tool verification from physical desktop behavior.

```text
OpenComputerUseFixture
  |
  | exports controlled state and receives fixture-only commands
  v
OpenComputerUseSmokeSuite
  |
  | starts a real MCP server and exercises all nine JSON-RPC tools
  v
assert snapshot and action results

Additional layers
  +-- Swift unit tests for parsing, tools, coordinates, snapshots, cursor motion, and SkyLight recipe logic
  +-- live SkyClick tests for real focus, pointer, and covered-Chromium behavior
  +-- repeatable stress script around the smoke suite
  `-- platform-specific Go and bridge tests
```

The fixture path is intentionally special-cased in `SnapshotBuilder` and uses a test-only local bridge.

It must not be mistaken for a control plane for third-party applications.

The stress script repeats the fixture suite and can additionally run a cursor-idle smoke check, while disabling the visual cursor for the repeated fixture operations.

The live SkyClick test is especially important because unit tests alone cannot prove a foreground app retained real macOS key, focus, and pointer state.

## Security and reliability implications

The design contains useful safety boundaries, but they are not a complete authorization system.

| Boundary | What it protects | What it does not prove |
| --- | --- | --- |
| App-scoped TCC grants | Prevents an unapproved app identity from using Accessibility or ScreenCaptureKit. | Does not decide whether a particular requested action is appropriate. |
| Local stdio and `0600` Unix socket | Avoids exposing a network automation service and limits socket access to the local user. | Does not provide per-request identity, audit, or approval. |
| Password-manager denylist | Blocks a narrow set of known sensitive bundle IDs. | Does not classify every sensitive app or website. |
| Explicit global-input gate | Makes hardware pointer takeover a conscious opt-in. | Does not prevent a semantic action from changing external state. |
| Explicit click methods with no silent fallback | Keeps an action within the selected input family when it fails. | Does not make a private OS API stable. |
| Bounded capture and tree rendering | Avoids unbounded screenshot size, traversal depth, and capture waits. | Does not make normal visibility recovery focus-invariant. |

`sky_click` is based on undocumented SkyLight ABI and event fields.

An operating-system update can break it even if its public Swift code still builds.

The correct failure behavior is to surface that failure and revalidate the specific target, not to silently use global HID input.

## Practical mental model

If you need one compact way to remember the system, use this:

```text
The MCP host thinks and decides.

Open Computer Use observes a selected native window as:
  accessibility structure + optional pixel image.

On macOS, a permissioned accessory app performs the work.

It tries semantic AX operations first.

If needed, it addresses input to the target process rather than the physical mouse.

The cursor you see is normally a noninteractive overlay that explains the action.

Only explicit global mode takes over the real hardware pointer.
```

## Source map

- [Swift package targets](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/Package.swift#L3-L60) defines the production, test, and experimental targets.
- [npm package builder](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/scripts/npm/build-packages.mjs#L13-L68) maps OS/architecture pairs to bundled native artifacts and produces the launcher.
- [CLI command model](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/OpenComputerUseCLI.swift#L3-L37) decides which macOS commands must use the app agent.
- [macOS entry point](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/apps/OpenComputerUse/Sources/OpenComputerUse/OpenComputerUseMain.swift#L20-L77) chooses proxy, MCP, doctor, CLI, and onboarding paths.
- [app-agent proxy and Unix socket](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/apps/OpenComputerUse/Sources/OpenComputerUse/MacOSAppAgentProxy.swift#L24-L385) implements LaunchServices startup, `0600` socket, request forwarding, and the accessory agent.
- [MCP JSON-RPC server](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/MCPServer.swift#L3-L142), [tool schemas](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ToolDefinitions.swift#L25-L192), and [dispatcher](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ComputerUseToolDispatcher.swift#L35-L101) define the public interface.
- [permission diagnostics](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/Permissions.swift#L67-L123) and [native onboarding](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/apps/OpenComputerUse/Sources/OpenComputerUse/PermissionOnboardingApp.swift#L7-L160) cover macOS permission setup.
- [app discovery and password-manager gate](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AppDiscovery.swift#L51-L169) and [denylist](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AppDiscovery.swift#L554-L575) cover target selection.
- [snapshot model and builder](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AccessibilitySnapshot.swift#L38-L244), [visibility recovery](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AccessibilitySnapshot.swift#L260-L333), and [window capture](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AccessibilitySnapshot.swift#L431-L646) implement observation.
- [service action routing and coordinates](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ComputerUseService.swift#L415-L788) and [low-level input simulation](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/InputSimulation.swift#L38-L242) implement actions.
- [software cursor overlay](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/SoftwareCursorOverlay.swift#L1-L410) and [motion model](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/CursorMotionModel.swift#L590-L758) implement visual feedback.
- [SkyClick recipe](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/SkyClickSimulation.swift#L78-L243), [private SkyLight bridge](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Sources/OpenComputerUseKit/SkyLightSPI.swift#L51-L228), and [live background regression test](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/packages/OpenComputerUseKit/Tests/OpenComputerUseKitTests/SkyClickLiveTests.swift#L16-L218) cover the special background-click path.
- [Linux entry and embedded bridge](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/apps/OpenComputerUseLinux/main.go#L1-L30) and [Windows entry and embedded bridge](https://github.com/iFurySt/open-codex-computer-use/blob/2b49e7a3026932c492dec7e326c848ea2de6567f/apps/OpenComputerUseWindows/main.go#L1-L30) establish the independent non-macOS architecture.
- [DeepWiki repository guide](https://deepwiki.com/iFurySt/open-codex-computer-use) was used for the independent architecture cross-check.
