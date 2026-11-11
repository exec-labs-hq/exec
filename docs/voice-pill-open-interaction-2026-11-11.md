# Floating voice pill opens Exec

Clicking the floating pill's body opens Exec and the conversation associated with the current voice request. The separate Open in Exec icon and its divider are removed. Microphone, End, lesson stop, destination, agent and model controls remain independent. Sidebar dock behavior is unchanged.

## Implementation

The body is an accessible HTML button behind passive content. Controls are sibling buttons above that target, so they cannot accidentally bubble through an ancestor navigation button. The body has a pointer cursor, native Open Exec title and keyboard focus outline.

Tauri's injected drag handler starts dragging on mousedown for a drag region and consumes that event. The navigable body therefore uses the existing platform drag operation after five pixels of movement. It starts once per gesture and suppresses a trailing pointer click. Keyboard activation and the next ordinary click remain available. Pointer release, cancellation and lost capture clear the pending gesture.

The existing `open_console` action still owns native window restoration/activation. The Console still owns voice-request conversation selection. No new IPC or voice lifecycle logic was introduced.

## Verification

The new navigation test initially failed four cases because the body target did not exist; the inline control case passed. The final affected-file run passed 45 tests in 1.35 seconds across VoiceCallPillNavigation, VoiceCallPill, VoiceCallPillLayout and CompanionApp. Coverage includes separate control actions, click/drag discrimination, trailing-click suppression, subsequent pointer/assistive activation, cancellation and lost capture, and absence of inline body navigation. Targeted ESLint and the desktop TypeScript check passed. No full agent-verify or unrelated suites ran, per the user's instruction.

Signed-in native QA used the isolated virtual display, app PID 62589. Clicking the status expanded a collapsed Console sidebar. Microphone mute/unmute and all three picker menus were visually checked. A physical spoken fixture asked Pi to run a command waiting two seconds and printing `check two`, without modifying files. The actual task completed. After navigating to Home, clicking unused pill space reopened that task and its result. Screenshots are retained privately in `/tmp/exec-voice-pill-open-20261111/`.

The isolated input API provides clicks but no drag or OS focus/minimize controls. Actual window movement, foreground activation and restoration from minimized state were not physically exercised. Drag discrimination is covered by deterministic tests; restoration reuses the existing native show/unminimize/activate path. This change does not certify the separate open audio-interruption investigation.

Pi performed a read-only review of the two component implementations and found no blockers; it did not run tests. The test call was ended, and the isolated dev stack was stopped. Ordinary `make dev` was restarted without QA flags and reached native app and voice-host readiness. No temporary diagnostic source was added.
