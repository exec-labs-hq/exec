---
name: isolated-desktop-qa
description: Test Exec's macOS UI on a same-login virtual display with app-local screenshots, clicks, typing, and scrolling while the primary desktop stays usable. Use for signed-in dev UI or signed-out QA bridge tests.
---

# Isolated desktop QA

Drive Exec as a person would, but only through `scripts/qa/control.py`. The debug app moves its own window to a virtual display; the control socket sends input to that app's WebKit view without moving the primary pointer or taking primary focus. This isolates **Exec's window**, not every macOS application or system dialog. This skill works from any coding agent that can run local shell commands **and view a local PNG or JPEG**. Do not infer UI behavior from `applied: true` or a command exit code; inspect the resulting screenshot.

## First decide which app is being tested

| Task | Profile | Start command | Every control command |
|---|---|---|---|
| Signed-in projects, Memory, managed/terminal agents, real user flows | Ordinary dev app using the user's existing data and Keychain | `EXEC_DEV_QA_ATTACH=1 make dev` | `python3 scripts/qa/control.py --dev ...` |
| Bridge input smoke test or signed-out UI | Separate `com.exec.app.qa` app and data | `make qa-dev` | `python3 scripts/qa/control.py ...` |

Run commands from the repository root, on the **same local macOS login** that owns the Exec process.
A container, remote shell, different macOS account, or Linux environment cannot use this login's local socket and display.
Captures contain the selected app WebKit viewport as PNG, not a global display rectangle; always use the returned viewRect for input. The control script locates the socket itself; do not copy or print `qa.token`.

## Hybrid two-stage workflow (`node-repl-testing` + `isolated-desktop-qa`)

Do not use slow GUI clicks or live LLM turns to test combinatorial input matrices, schema validation, or concurrency semaphores.
When a task mixes protocol/tool/adapter verification with real UI and agent flows, execute in two stages:

1. **Stage 1 - Fast programmatic sweep ([node-repl-testing](../node-repl-testing/SKILL.md) + single-file unit tests):**
   - Before driving the desktop window, use `node --import tsx` probes and targeted single-file tests (`vitest` / `cargo test`) to verify pure tool adapters, schema validation, structured error reasons (`missing_field`, `bad_value`, `unknown_field`, `jsx_syntax`, `unknown_icon`), node-tree truncation, XPath escaping, bundle freshness, and semaphore starvation.
   - Fix deterministic bugs and lock them in with fail-before-fix unit tests first so the live app run is not blocked by avoidable schema or build issues. Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
2. **Stage 2 - Visual & E2E verification (`isolated-desktop-qa`):**
   - Use `scripts/qa/control.py` on the virtual display for behaviors that require the real WebKit + Tauri + daemon stack: live coding-agent sessions, Tauri event delivery (`studio://agent-opened`, `studio://sync`, `studio://generation`, `studio://run-activity`), workspace split-pane transitions, popout window behavior, and pixel-level layout/placeholder inspection.
   - When a live UI update or click appears missing or stale, combine `control.py capture` with the in-window diagnostic overlay ([diagnostic overlay](references/overlay.md)) to render event counts and session state directly into screenshots without opening DevTools or stealing focus.

Signed-in mode has real project, Memory, agent, and backend writes. The separate QA profile has no signed-in projects, Keychain credentials, or usable real-agent Memory flow. Never use `make qa-dev` to satisfy a signed-in test request. The flags are startup options, not commands that attach to an already-running app. Use `--dev` **before** the subcommand, as in `control.py --dev capture`.

## Start or reuse the correct process

1. Run `python3 scripts/qa/control.py --dev status` for signed-in work, or `python3 scripts/qa/control.py status` for signed-out work. A healthy result includes a PID, `displayId`, `window.visible: true`, `window.contained: true`, and `window.displayId` equal to `displayId`. Reuse that process.
2. If signed-in status fails, determine whether the ordinary `make dev` is already running (check its terminal or use read-only `ps -axo pid,ppid,command | rg 'dev-stack.sh|tauri dev|target/debug/exec'` and inspect matches). If it is running without `EXEC_DEV_QA_ATTACH=1`, it **cannot** be controlled in place. Explain that the existing dev stack must be restarted with the flag. Do not launch a second ordinary app: `make dev` stops existing dev supervisors and shares the same data root.
3. Only when no ordinary dev process is running, start `EXEC_DEV_QA_ATTACH=1 make dev` in a persistent terminal/PTY. It is a long-lived stack; do not wait for it to exit. For signed-out work, first check whether an old QA process or port 5174 is still in use; start `make qa-dev` in a persistent terminal only when neither is running. Wait until the matching `status` passes before input.
4. If the returned window label is `auth`, handle the visible sign-in flow only when authorized by the task. A native Keychain prompt after a rebuild needs the user to approve it; do not type or copy credentials. Avoid unnecessary rebuilds during a signed-in audit because a new debug app signature can trigger another prompt.

If the coding agent's own chat cannot start or run a trivial shell command, that is an agent/runtime failure before this skill runs. In particular, a Pi managed chat that says `Task could not finish` before any `control.py` call has **not** tested the QA bridge. Report that separately; do not silently switch agent types when the user named Pi.

For managed Codex QA, try GPT 6 Luna with Medium effort. When using the Pi coding agent, try Claude Sonnet 5.5. For terminal-agent QA, use only AGY (Antigravity). If a task requests another terminal agent, report the conflict before starting an agent session.

For a requested managed or terminal agent flow, navigate to the requested project and worktree in Exec's sidebar, open the requested agent from the worktree's new-tab menu, and visually verify its harness, model, and effort before sending a task. Use a second **new** session for retrieval checks; answers in the original session may come from chat history. Do not substitute a different harness or project merely because it starts more easily.

## Capture, inspect, act, verify

Use the same profile option for the entire run. Example for signed-in mode:

```bash
python3 scripts/qa/control.py --dev capture
# View the PNG at the returned "path" with your agent's image viewer.
# Choose a point inside the returned viewRect, using PNG pixel coordinates.
python3 scripts/qa/control.py --dev click 700 430
python3 scripts/qa/control.py --dev capture
# View the new PNG and check the visible result.
```

Replace the example coordinates with coordinates from **your** screenshot. The returned `viewRect` marks the WebKit area in image pixels; `control.py` converts those pixels to view-local coordinates. Do not use macOS global coordinates, code-derived CSS positions, or coordinates from an old frame. View the PNG through the coding agent's passive image reader, not `open`, Preview, or another foreground app.

Each capture grants **one action within ten seconds**. The action consumes the lease. If inspecting the screenshot took too long, capture again immediately before the action and confirm its PID/window/geometry still match what you inspected. After **every** click, type, or scroll, capture and inspect again. A resize, relaunch, different controller's capture, or changed window requires a new capture. Only one coding agent should drive a given Exec window at a time; independent code work may continue in parallel.

Some UI actions are asynchronous. After submitting a prompt or starting a load, wait briefly and take further **read-only captures** until the visible state settles. Do not send the prompt or click again merely because the first post-action frame still says `Generating` or `Loading`.

Commands (replace coordinates after inspecting the current frame):

```bash
python3 scripts/qa/control.py --dev click 700 430
python3 scripts/qa/control.py --dev type 500 330 'Short text to enter'
python3 scripts/qa/control.py --dev scroll 800 650 350
python3 scripts/qa/control.py --dev drag 400 700 640 700
```

`drag x y x2 y2` presses at the first point, moves in 16 equal steps and releases at the second point, both in PNG pixel coordinates inside the viewRect. Use it for timeline clips, trim handles, playheads and panel resizers.

`type` first clicks the coordinate, then sends the text as individual key events. Its text argument must be nonempty and at most **512 UTF-8 bytes**. Keep agent prompts short; long or Unicode-heavy prompts may exceed the limit. Scroll at a point inside the intended scroll pane, with a modest nonzero delta (absolute value at most 1000); inspect movement and reverse the sign if needed. The bridge provides click, type, scroll, and drag, not hover, keyboard modifiers, or a general OS input API.

For an agent prompt inside an Exec terminal, use the terminal's visible input row. A reliable sequence is **capture -> type prompt -> capture and read it -> fresh capture -> send Return -> capture and confirm generation**. In zsh/bash, Return can be sent with `python3 scripts/qa/control.py --dev type 500 330 $'\r'`. Use a fresh coordinate from the current screenshot. Pass text as one safely quoted argument; never interpolate untrusted text into a shell command. If `applied: true` appears but text is absent, treat it as unverified: inspect the tab/process and, if the terminal is dead, start a fresh session in the UI.

## Smoke-test the input path (signed-out profile only)

For bridge validation, start/reuse `make qa-dev`, run `python3 scripts/qa/control.py smoke-fixture`, capture, and inspect the visible button, field, and scroll pane. Use **one capture per action** to click, type, and scroll. Require the button to read `Clicked`, the field to contain the entered text, and the pane to move in screenshots. Run `python3 scripts/qa/control.py clear-fixture` before product screenshots. `smoke-fixture` is intentionally disabled in `--dev` signed-in mode; for that mode, prove a harmless click/type/scroll on the actual UI instead.

## When a step fails

| Result | Action |
|---|---|
| App data/token/socket missing or connection refused | Check profile (`--dev`), local login, and whether the opted-in process is alive. A stale file or an unflagged `make dev` is not a working attachment. |
| The agent can run commands but cannot view the returned PNG | Stop visual QA and report the missing image-viewer capability. Source inspection or `applied: true` does not replace looking at the frame. |
| Window not visible/contained on the expected virtual display, display changed, or capture fails | Stop input. Do not use the primary display or global GUI automation as a fallback. |
| `QA action needs a fresh frame` or `QA action target or frame changed` | Capture again, recheck the image/window geometry, then retry once. The lease expired, was consumed, or the window changed. |
| `QA text length invalid` | Shorten the UTF-8 text to 512 bytes or less; send a fresh capture before each additional chunk. |
| Native input reports focus/pointer change (including `-26`) | Capture before deciding whether to retry; input may have partly applied. Stop if the primary focus/pointer invariant keeps failing. |
| `applied: true`, but no visible change | Do not record a pass. Inspect the screenshot, UI state, and agent/terminal process; use a fresh tab if the old terminal is unresponsive. |

The socket and screenshot are private to the selected app-data root. Treat signed-in frames as sensitive. Stop **only the dev process you started** when finished; do not stop the user's pre-existing stack. For implementation details and platform limits, read [same-login runtime](references/same-login-runtime.md). For temporary UI event tracing during a bug fix, read [diagnostic overlay](references/overlay.md).

For the separate signed-out QA profile, run `make qa-stop` from the repository root when finished. It stops this checkout's QA launcher, app, and port 5174 server, which releases the app's retained memory, then removes only the QA Rust build output. It is safe to run again when QA is already stopped. Do not use `make stop` for QA; that target also stops ordinary development and Docker services.

## Spoken audio acceptance

For a real speaker/microphone/provider test with process-scoped reply capture, follow [physical voice QA](references/voice-physical.md). Keep GUI control on this isolated path. A visual Speaking state alone is not proof of audio quality.
