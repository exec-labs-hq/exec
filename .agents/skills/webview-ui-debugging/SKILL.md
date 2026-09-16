---
name: webview-ui-debugging
description: Debug desktop Console UI bugs by driving the real running Exec app in its WKWebView with native mouse and keyboard events, an on-screen diagnostic overlay, and screenshots. Trigger when a click, focus, hover, drag, or navigation works in a browser or an isolated repro but fails in the desktop app, when a control "does nothing", or when a UI symptom cannot be explained from source reading. Do not use for backend, engine, protocol, or pure logic bugs.
---

# WebView UI Debugging

The desktop app renders in **WKWebView (WebKit)**, not Chromium.
A repro in Chrome, headless Chrome, CDP, or jsdom is a different engine with different input, focus, and layout behavior, so it can pass while the real app fails.

When a UI interaction fails only in the app, reproduce it **in the app**.

## When source reading is not enough

Stop reading and start driving when any of these is true.

- An isolated repro passes but the real app fails.
- A control is visibly enabled and clicking it produces no state change.
- The symptom involves focus, blur, hover, pointer capture, collapsing or animating containers, or elements that move while the pointer is down.
- You cannot name the exact failing line from evidence you have already collected.

## Workflow

1. Confirm the dev stack is running: `ps aux | grep -E "app-native|vite" | grep -v grep`.
   If it is not, start it with `make dev` from the repo root and wait for `[harness-host] loaded ... pack(s)`.
2. Add a temporary on-screen diagnostic overlay to the component under suspicion (see below).
   Fast Refresh applies it without losing app state.
3. Drive the exact user path with native events and screenshot after every step.
4. Read the overlay in the screenshot and name the first event that is missing or wrong.
5. State the violated invariant in one sentence before touching production code.
6. Apply the smallest fix at the boundary that owns the invariant.
7. Remove all diagnostics, then re-run the same path end to end on the clean build.
8. Promote the invariant to a regression test that fails before the fix and passes after.
9. Run the gates in `docs/architecture/testing.md`.

## Setup

Build the input helpers once. `osascript ... click at` is unreliable; CGEvent is not.

```sh
mkdir -p /tmp/clicker && cat > /tmp/clicker/click.swift <<'EOF'
import Cocoa
let a = CommandLine.arguments
let p = CGPoint(x: Double(a[1])!, y: Double(a[2])!)
let src = CGEventSource(stateID: .hidSystemState)
CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(120_000)
CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(90_000)
CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
EOF
cat > /tmp/clicker/type.swift <<'EOF'
import Cocoa
let src = CGEventSource(stateID: .hidSystemState)
for ch in CommandLine.arguments[1].unicodeScalars {
  var u = [UniChar(ch.value)]
  let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)!
  down.keyboardSetUnicodeString(stringLength: 1, unicodeString: &u); down.post(tap: .cghidEventTap)
  let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)!
  up.keyboardSetUnicodeString(stringLength: 1, unicodeString: &u); up.post(tap: .cghidEventTap)
  usleep(15_000)
}
EOF
cd /tmp/clicker && swiftc -O click.swift -o click && swiftc -O type.swift -o type
```

Locate the app window, then create screenshot and click wrappers bound to that window.
Read [references/driving-the-app.md](references/driving-the-app.md) for window lookup, the coordinate math, and the wrapper scripts.

## Diagnostic overlay

Console logs are not readable from a Tauri webview without a devtools session.
Render the evidence into the window instead, so a screenshot is the transcript.

Add to the suspect component, marked `TEMPORARY DIAGNOSTIC`, guarded to one instance (for example `layout === 'home'`), then log every step of the interaction: capture-phase document listeners, `pointerdown`, `pointerup`, `click`, `focus`, `blur` with `relatedTarget` and `document.activeElement`, and the first line of the handler that is supposed to run plus every value in its early-return guard.

Read [references/overlay.md](references/overlay.md) for a drop-in overlay and the standard event probes.

## Reading the trace

| Trace | Meaning |
|---|---|
| No lines at all | The webview never received the event. The first click after window activation is consumed by activation; click again. |
| `pointerdown` on the target, no `pointerup`, no `click` | The element left layout between press and release. Look for a state change on press that collapses, hides, or re-centers the element. |
| `pointerdown` on A, `pointerup` on B, `click` on their ancestor | Layout shifted under the cursor. The click is delivered to the common ancestor, so the intended button never fires. |
| `blur ... related=null active=body` while pressing a button | Normal WebKit. It does **not** focus a button on mouse press. Never treat a null `relatedTarget` as "focus left this component". |
| Handler line logs once, no further lines | An early-return guard blocked it. The logged values name the blocker. |
| Handler and success line both log | The interaction is fine; the bug is downstream in state or render. |

## WebKit rules worth remembering

- A mouse press on a `<button>` does not move focus in WebKit. Chromium focuses it. Any collapse-on-blur logic must require a real next focus target.
- Never change layout on `pointerdown` in a way that moves the pressed element, or the `click` is silently lost.
- Anything inside `overflow-hidden` with an animated `grid-template-rows`, `height`, or `max-height` can leave layout mid-click.
- Vertically centered pages (`justify-center`) shift **both** ways when any child grows, so growth on press moves every control on the page.

## Evidence standard

- A screenshot of the overlay is the proof. Quote the exact lines in the report.
- Never claim a root cause from source reading, a Chrome repro, or a passing unit test alone.
- The fix is not verified until the same native click path is replayed on a build with all diagnostics removed.
- Every removed diagnostic must be replaced by a test that encodes the invariant. Extract a small pure rule (as `ui/console/composer-focus.ts` does) when the invariant lives inside a React handler, so it can be tested without a DOM.

## Safety rules

- Native events drive the real desktop. Raise the Exec window first and confirm each step by screenshot before sending the next one.
- Do not type real credentials, tokens, or private prompts into the app while driving it.
- Never leave diagnostics, overlays, or repro files in the repo. `git status` must show only the fix and its tests.
- Do not screenshot the whole screen when the window rect is known; capture only the app window.
- Stop the stack the way it was started. See the shutdown steps in `skills/node-repl-testing/SKILL.md`.
