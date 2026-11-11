# Voice pill focus and agent selector follow-up - 2026-11-10

## Intended behavior

The live call docks in the sidebar while the native Console is focused and its sidebar is available. Outside Exec, or when a full-window overlay covers that sidebar, the floating pill presents the same call. A visible but unfocused window must never count as focused.

The coding-agent picker must include ready, enabled terminal agents as well as chat agents. Terminal selections must use terminal launch and prompt delivery, rather than pretending to be chat sessions. Tasks and projects must be visibly separate in the destination picker.

## Focus regression

The previous `useVoiceDockMode` initialized focus from `document.visibilityState`. On macOS a Console can remain visible while another app has keyboard focus. It also set focus true on DOM `focus`, `pointerdown`, and `keydown` events, while deliberately ignoring native DOM blur because WKWebView can emit it spuriously. Thus a modifier event could undo a real native focus-loss notification and hide the floating pill.

Fail-before tests ran the actual hook with its native ports injected:

1. A visible Console with native focus false incorrectly returned `docked: true`.
2. After `dock:changed(false)`, a modifier key and DOM focus event incorrectly changed it back to true.
3. A later call with a failed event subscription retained a previous true focus value.

Each failed as expected false, actual true before its correction. Baseline source and transcribed failing output are under `/tmp/exec-voice-rca-20261110/focus-handoff-baseline/`.

Native mode now starts with no focus claim. It subscribes to the Console's native focus event before querying `plugin:window|is_focused` through the existing finite IPC wrapper, and refreshes on call transitions. A revision counter ensures that a newer event wins over an older asynchronous query. Only browser preview uses DOM key/focus hints. A failed read or subscription leaves the live call floating. Open in Exec waits for native focus confirmation before hiding that pill. Cleanup fences old queries and removes listeners.

No native hotkey, window-event publisher, sidebar layout, or dock component was changed. The native focus query is already permitted by `core:window:default`; no capability expansion was needed.

An app-local diagnostic in the signed-in native Console displayed `Native Console focus query succeeded: false; document visibility: visible`. This directly confirms both the visibility/focus distinction and that the actual labelled Tauri query succeeds. The screenshot is `/tmp/exec-voice-selector-20261110/native-focus-visible-unfocused.png`. The diagnostic was removed and the platform source restored byte-for-byte before clean acceptance.

## Destination design

Tasks is a separate row above an inset divider. Projects sit below it in a labelled group with their own quiet heading. Selection, checked state, row actions, bounded height, and scrolling retain the existing behavior. A Tasks-only menu has no empty project heading or divider.

The new grouping test failed before the change; all seven destination-menu cases pass afterward. Styling uses existing color, radius, typography, and spacing tokens.

## Terminal-agent omission

Read-only investigation confirmed that voice consumed only `useReadyHarnesses`, which reads the chat Harness Host inventory. Terminal agents come from `useTerminalAgentCatalog`, have opaque terminal catalog IDs, and launch through a separate PTY path. There was no terminal-agent branch in voice admission.

The picker now merges the ready/enabled native terminal catalog with chat choices. Terminal IDs retain an explicit terminal tag, never enter managed chat preparation, and offer no invented model catalog. Tasks stays selected when a terminal is picked; it clearly requires a project. A pending Tasks terminal choice follows the next explicitly selected project. Clicked and spoken agent selection preserve the same tag.

Terminal admission rechecks availability, project/worktree ownership, and the captured account before submission. It bypasses chat-turn and teaching listeners. A bounded native launch confirmation or confirmed typed submission must succeed before the voice says that the terminal opened. That acknowledgement explicitly directs the person to the terminal for progress and does not claim the work completed. An unavailable agent is not silently substituted; its invalid display identity is omitted while ready replacement choices remain reachable, including a singleton list.

Fail-before cases covered missing terminal dispatch, premature launch acknowledgement, lost tags, Tasks refusal, missing dispatch ports, account replacement, disappeared agents, spoken destination promotion, native-payload validity, and rendered singleton pickers.

### Native E2E exposed a worktree ownership gap

In the signed-in native app, Antigravity was selected while Tasks remained selected, then the Exec project was explicitly selected. A fresh call handed off the spoken terminal request at 22:59:15 IST. No new AGY process started; the Console changed from Home to an empty live workspace. At 23:00:00, the bounded 45-second launch confirmation reported failure rather than claiming success.

The terminal tab command had written into the currently active workspace tab state even though no worktree was active. A selected other project therefore did not own or reveal the terminal. This live run is a failed acceptance case, not a pass based on the voice acknowledgement. The recording is `/tmp/exec-voice-selector-20261110/terminal-handoff-fresh/reply.wav`.

The correction adds an explicit target-worktree staging operation. It hydrates that worktree's saved tabs, persists the added tab, and advances a background revision so retention sees the change. Ordinary updates retain their previous no-op behavior when no owner exists. The current route, active worktree, and any existing selected tab stay unchanged.

A runtime-only start intent makes a newly retained terminal install its xterm output handler and then request native start. This preserves output received before its view is opened and supports both launch-prompt and typed-input agents. The start intent and one-shot prompt are omitted from serialized tabs. Opening the view does not start a second process. Retention excludes the active worktree's stale cache, so closing a newly opened terminal actually releases its process. Cancellation before native acceptance cannot produce a successful handoff.

Eight real-hook/real-session-owner regressions cover Home, an unrelated active worktree, saved-target hydration, startup failure, early output, close/unmount cleanup, active-tab preservation, cancellation, and typed fallback. The focused ownership run passed 32 cases across seven affected files in 1.20 seconds; independent review also ran the eight-case integration file successfully.

The native repeat at 23:13:16 started a new Antigravity process with the expected request while Home stayed visible. Its working directory matched the selected Exec repository. A bounded read-only diagnostic of the retained xterm buffer showed the actual command activity, `echo "terminal voice check"`, and its output `terminal voice check`. Evidence is under `terminal-background-final/` in the private directory. This established real execution rather than relying on the voice's claim.

### Preserve native checkout validation

The Exec worktree record names branch `main`, while `git branch --show-current` returns `exec-voice-feature`. Native repository navigation checks root, common repository, branch, ownership and active state; it refuses this mismatch. The project-open attempt was refused too. Neither Git nor the stored branch was changed to make the test pass.

Background terminal delivery now awaits the same existing native explicit-send/navigation validation before staging, and checks the captured account again afterward. The native call updates the selected-worktree pointer without navigating the UI. Refusal prevents terminal creation, a replacement account cannot inherit the request, and later picker changes cannot retarget an admitted request. The updated Console hook tests pass 14/14; final TypeScript and focused lint checks pass.

Final guarded acceptance used the existing `exec-mcp-qualification-20261024` QA project, whose recorded and actual branch both equal `wt-8rchw`. Separate spoken requests selected the project, selected Antigravity, and requested an echo command without file changes. At 23:26:40 IST, a new Antigravity process received that request in the selected worktree while Home remained visible. Read-only checks confirmed the exact working directory, native selected-worktree pointer, matching branches and navigation revision 7. The captured prompt differed only in capitalization from the requested phrase; the strict case-sensitive check failed and the case-insensitive check passed. Both results remain in `guarded-terminal-final/launch-proof.json`.

Opening this matching worktree subsequently passed native validation. Its existing active chat remained selected, as intended. The final voice-created tab was outside the visible tab-strip area; final terminal output and duplicate-start behavior were not established through that view. Actual echo execution was established in the preceding native run, while early-output preservation, view attachment without a second start, and close cleanup are covered by the focused session-owner tests. These are distinct pieces of evidence, not a claim that every step passed in one uninterrupted run.

The call was explicitly ended. Stopping the owned QA stack removed both test Antigravity processes; the three pre-existing external Antigravity processes remained running. Temporary diagnostic sources were restored byte-for-byte. The ordinary dev stack was restarted without the isolated QA flag.

## Verification scope

The user excluded full repository verification. Only affected test files and focused static checks are run. The focus/platform/destination run passed 21 cases across three files in 1.14 seconds, with targeted ESLint passing.

The first terminal integration run passed 114 focused cases across 14 affected files in 1.78 seconds. These tests did not cover launching from Home into another worktree, which the subsequent native run disproved. Targeted ESLint and desktop TypeScript checking passed. They do not replace the failed native acceptance above.

Actual native destination rendering showed the requested Tasks divider and Projects heading. A separate capacity sweep rendered the real companion and agent panel in headless WebKit at 2, 8, 16 and 32 choices with no errors; panel heights were 82, 274, 280 and 280 pixels, with the last row reachable by scrolling. Native app snapshots intermittently captured a blank expanded agent menu despite valid measured dimensions, then rendered the same list correctly. Its cause was not established; no speculative CSS correction was made. Antigravity selection and the explicit project switch succeeded in the native UI.

Isolated native QA deliberately makes Exec's windows nonfocusable to preserve the person's primary desktop. It can verify the real floating presentation outside Exec, but it cannot independently establish real foreground docking or inject the physical global hotkey. Native focus transitions and modifier behavior are exercised through the actual hook's deterministic tests. These boundaries must not be relabelled as physical hotkey acceptance.

The terminal integration confirms accepted launch and prompt delivery. Terminal completion is not automatically observed by the voice runtime; a model paraphrase claiming completion is not execution evidence. Audio capture and signal checks also do not prove that an intermittent perceptual break can never recur. The preceding audio investigation and its measured corrections are recorded separately in `docs/voice-pill-delegation-2026-11-10-rca.md`.
