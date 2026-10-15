# Same-login QA runtime

`make qa-dev` runs `scripts/qa/start-qa.mjs`. The launcher starts Vite on port 5174, stages the native sidecars, and launches `tauri.qa.conf.json` with `EXEC_ISOLATED_QA=1`. The debug-only app identifier is `com.exec.app.qa`, which gives it separate app data. The QA app creates a virtual display, moves its WebKit window there without activating the app, and starts an owner-only Unix socket in its app-data directory.

`scripts/qa/control.py` uses the socket for `status`, `capture`, `smoke-fixture`, `clear-fixture`, `click`, `type`, and `scroll`. The fixture is for input validation only and must be cleared before product screenshots. Captures produce a ten-second, single-use lease bound to the QA PID, window number, display, and WebKit viewport. Input is delivered on the QA app's main thread directly to its own WebKit view. The bridge checks that the foreground app and pointer stay unchanged.

The QA app holds its Clerk client token only in memory. Its daemon uses a credential provider that never reads the user's Keychain. Browser password and import operations are denied. This removes password prompts from the current bridge smoke flow and prevents QA from borrowing production credentials.

`EXEC_DEV_QA_ATTACH=1 make dev` starts the ordinary debug app with its existing data root and Keychain session. The flag must be present at startup; the socket cannot retrofit an already-running dev process. Its Console and auth windows move to a virtual display before control is accepted. This is an opt-in relocation of the real app, so project, Memory, agent, and backend writes affect the person's account. Use `scripts/qa/control.py --dev` for that socket. The signed-in mode disables the smoke fixture and agent `computer_*` tools. Do not copy credentials or bypass authentication.

The bridge captures the virtual display, so treat screenshots and the control token as sensitive in signed-in mode. Stop the dev stack when testing is finished. Display removal or macOS window migration can end isolation; stop immediately if status or capture no longer reports the expected virtual display and contained window.

The virtual display and WebKit event path rely on macOS behavior that can change between OS versions. On each target build, run the visible click/type/scroll smoke test and verify the primary focus and pointer invariants before using the bridge for product evaluation.

QA disables this process's public application activation requests before Tauri constructs its runtime, and makes both app windows nonfocusable. Accessory policy alone does not prevent Tao's launch activation or a later window `show()` from taking focus. Native WebKit events still use the app-local responder without making a key window.

macOS can restore the virtual display as a mirror of the physical display. Such a display can report positive physical-screen bounds while having no separate `NSScreen`. QA and Computer use share a lifecycle that extends only the owned virtual display with a session-scoped configuration and retries temporary WindowServer configuration failures off the main thread. QA then waits for the exact AppKit screen before placement. A mirrored or inactive virtual display never counts as ready. No origin-based readiness heuristic is used.
