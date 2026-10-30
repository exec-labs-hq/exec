# QA attachment startup investigation - 2026-10-27

## Conclusion and evidence limit

The supplied log proves a fatal QA placement failure after successful build,
API startup, and virtual-display acquisition. It does not identify which native
isolation condition failed. The exact command succeeded in the investigation
before any production source changes. The original intermittent failure is
therefore **not root-caused or claimed fixed**.

The confirmed code defect is loss of failure identity: six distinguishable
conditions produced the same `-2`. This diagnostic defect is reproduced and
fixed with a fail-before-fix native regression. The change preserves terminal
failure behavior; it does not retry or accept failed isolation checks.

## Observed failure chain

From the pasted terminal transcript:

1. API `/health` returned 200, Vite became ready, and Rust compilation completed.
2. At 11:42:14, Exec reported virtual display 4 at `(1512, 0)`, `1920x1080`.
3. In the same second, QA reported `QA window placement failed (-2)`.
4. Desktop exited. The dev supervisor stopped the API, and its exit cleanup
   pruned build caches. API shutdown and pruning followed the desktop failure.

The owning path is `apps/desktop/src-tauri/src/qa/mod.rs::start`:
`acquire_display` -> place hidden Console -> place hidden auth -> place selected
visible window -> verify visibility/containment -> start QA socket. Any error
logs `startup failed` and requests `exit(1)`.

`qa/native.rs::place` dispatches the native placement through the app's WebKit
main-thread callback. `qa/native_input.m::qa_native_place` was the only producer
of the placement `-2`: wrong actual screen, failed frame containment, active
Exec application, changed foreground PID, or changed/unreadable pointer data.
The old combined Boolean expression erased which predicate was false. It also
erased which of the three placement calls failed.

An absent AppKit target screen returns `-4`, and an oversized or unavailable
window returns `-1`. Neither explains the reported `-2`. This does not rule out
a display/window association changing after AppKit found the target.

`scripts/dev/dev-supervisor.mjs::run` terminates the other service when either
service exits. The API shutdown is consistent with that ownership policy.
The transcript does not establish why Tauri reported a normal exit to its
supervisor after the native app requested failure; no exit-status fix is claimed.

## Reproduction and native probes

No pre-existing dev app was running. The ordinary dev QA socket refused a
connection. No `~/.exec/diagnostics` directory existed at investigation start.

Running exactly `EXEC_DEV_QA_ATTACH=1 make dev` with the existing source produced:

- 11:47:41: virtual display 8 created at `(1512, 0)`, `1920x1080`.
- QA status: PID 35950, auth window 5913, `visible=true`, `contained=true`,
  window and session display IDs both 8.
- Capture: a real 1920x1080 virtual-display image, visually inspected. It showed
  a blank auth window during loading. This proves placement, not auth readiness.
- Only this investigation's stack was stopped with Ctrl-C afterward.

A temporary standalone Objective-C probe created the same virtual-display
identity and exercised the original production placement function on a real
hidden NSWindow, then showed it. Both returned zero. Its observations were:

```
target=7 actual=7 frame={{1562, 40}, {1320, 892}}
targetFrame={{1512, -98}, {1920, 1080}}
contained=1 active=0 foreground=629/629
pointer=(1061.4,579.3)/(1061.4,579.3)
```

The probe needed normal AppKit launch/event processing before `NSScreen`
registered the display. An earlier probe without that processing returned only
`-4`; it did not reproduce the reported `-2`. These observations provide no
basis to remove hidden-window validation or introduce speculative retries.

## Implemented diagnostic repair

`qa_native_place` now reports separate terminal codes:

| Code | Failed condition |
| --- | --- |
| -5 | Actual window display differs from requested display |
| -6 | Window frame is not fully contained in target display |
| -7 | Exec is active |
| -8 | Foreground application changed during placement |
| -9 | Pointer moved during placement |
| -10 | Pointer position is unavailable/nonfinite |

Failure-only native diagnostics record all of those observations together,
including requested/actual screen IDs and both frames. Rust adds the window
label, display ID, and show flag to the error. Pending-screen retries remain
bounded and off-main; terminal failures remain terminal. Input guards and
activation policy are unchanged. No sign-in, account setting or agent task was
submitted during this investigation.

The native fixture compiles and invokes the actual production Objective-C
function. It controls external observations without opening windows or moving
input. Before the change its outputs were:

```
actual:   [0, -4, -2, -2, -2, -2, -2, -2]
expected: [0, -4, -5, -6, -7, -8, -9, -10]
```

After the change the exact test passes. Rust tests cover pending then ready,
fixed deadline, dispatch failure, terminal failure without retry, and the
specific actionable messages. Tests were extracted to keep implementation
files under 300 lines.

## Resolution criteria for the original failure

A recurrence must identify its condition before any behavior change is made.
For screen/containment failures, establish actual AppKit geometry and event
ordering, then reproduce that specific sequence before changing placement.
For activation failures, trace the real activation caller. For pointer or
foreground changes, distinguish external activity from app-caused input before
changing policy. Do not automatically activate the app, restore the pointer,
skip checks, or retry a terminal error to obtain a passing startup.

The original RCA remains open until that evidence exists. A successful launch
cannot prove an intermittent defect has been repaired.

## Verification

- Native placement tests: 2 passed, 2.17 seconds (including native compilation).
- Focused Rust placement tests: 5 passed, 0.06 seconds after 20.25 seconds build.
- Post-change real startup: 11:50:23, display 9, PID 39472, Console 6177.
  Status and capture verified visible/full containment and matching screen IDs.
  The inspected captures showed the Console loading screen, including a later
  capture at 11:50:52; no claim of full application readiness is made. Only the
  owned stack was stopped with Ctrl-C. No placement failure occurred.
- Native fixture now exercises all eight scenarios both hidden and shown, with
  sampler-call assertions; final focused run passed in 2.51 seconds.
- Full verification: `bash scripts/agents/agent-verify --keep-logs` passed all
  27 gates in 338 seconds. Gates: line-budget, line-budget-test, agent-context,
  diff-check, memory-reset-test, mcp-python, ci-workflows, qa-native,
  runtime-staging, core-typecheck, core-lint, core-protocol, core-test,
  desktop-lint, desktop-typecheck, desktop-ui, desktop-contracts,
  desktop-e2e-lint, desktop-e2e-types, studio-lint, studio-typecheck, studio-test,
  reliability-faults, go, tauri-fmt, tauri-test, and tauri-clippy. No gate was
  skipped by this invocation. Desktop UI reported 3,339 passing tests.
- Independent read-only Pi review checked the source and regression design.
  The review's over-specific active-application wording was corrected; failed
  placement already logs actual screen IDs/frames, and the fixture now verifies
  its sampler is invoked. No code worker wrote files.
- Pre-existing edits to the activation test and placement-test timeout were
  preserved. No commit or push was made.
