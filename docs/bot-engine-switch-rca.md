# Bot agent and model switching

Development branch is `codex/isolated-work`.

## Product invariants

A Bot retains its conversation ID, history, name, instructions and icon when its agent or model changes. No new conversation is created. Project and legacy task chats keep their existing New chat / Keep this chat confirmation and behavior. An accepted paid turn is never interrupted by a configuration change.

## Reproduced causes

1. Voice reduced selected Bot offers to one bound model, removed the agent list and discarded every agent/model pick. The Console selection callback separately returned early for selected Bots. Three real-container tests failed across floating, expanded and collapsed layouts before the fix.
2. The shared composer used the project fork flow for Bots. Keep this chat explicitly cancelled the selection; it was not a successful change followed by a renderer failure. Real TaskComposer menu tests reproduced the wrong Bot flow. The project flow remains covered by its existing fork-guard tests.
3. Native bindings were immutable and the unstarted-Bot resume predicate excluded conversations with existing turns. A deterministic native handoff test failed with `harness_session_unavailable` when the original predicate was restored. The corrected path starts the selected engine against the same durable Bot.
4. Both Voice model triggers became read-only when a Bot model had no effort ladder. Separately, catalog fallback could display a different default model and treat selecting it as a no-op. Models without effort still need a usable model picker. Bound-model tests reproduce explicit missing models, native defaults, collisions and choice bounds.
5. Needs you was a token. The updated row reuses the exact existing worktree attention icon, including its accessible status and right alignment.

## Implementation and safety

- `harness_personal_engine_update` validates an owned active personal Bot and an available enabled agent/model. It closes the previous attachment before changing the same binding. Failed closure preserves the previous selection.
- Engine changes serialize with sends and commands. Active or unsettled work returns a retryable busy result. Changing the selection creates no conversation, turn or model request.
- Migration v79 records a history cutoff. The replacement engine's next normal request receives at most 30 KB of quoted recent visible user/assistant history. Tool/private reasoning content is excluded, and the visible ledger stays intact.
- Typed and spoken controls use the same runtime callback. Canonical native results update cached metadata and notify live Bot views. Selection failures retain the previous engine and draft.
- Pending configuration prevents new Bot preparation. Per-account/Bot epochs fence late resumes, cached warmups and old prepared messages, including switching away and back to the same engine.
- Send and command IPC carries optional expected harness, model and Host binding generation. Native checks run before recording or dispatching work. Older callers remain compatible.
- Spoken choose-agent replies wait for native success before acknowledging or applying effort. Ownership uses the account, actual call ID, selection revision and stable destination key. Per-call deduplication admits a bounded number of operations without evicting an accepted request.
- Floating and sidebar controls retain their layout while showing pending or failed changes. Native companion feedback is optional, bounded and validated. Effort remains in the shared model dropdown for models that report an effort ladder.
- Project and legacy task behavior is opt-in protected. Unknown off-page task purpose is resolved natively; failed lookups cannot enable a Bot fork.

## Verification scope

Focused renderer tests cover real menus, all three Voice layouts, native default models, async acknowledgement, account/call/destination races, stale cache writes, retry identity, draft preservation and unchanged project confirmations. Native checks cover same-ID startup, history, model-only changes, ownership, busy work, send/command fences, failed cleanup and migration compatibility. The E2E host registers the new operation and tests an unchanged ledger after engine replacement.

The native worker passed 49 unique focused tests and both changed crates' Clippy checks with warnings denied. The primary agent independently reran the 13 engine-focused native tests. Full repository verification and full Playwright suites were excluded by the user's instruction. Scripted native tests and real browser component previews do not establish live vendor or physical microphone/hotkey behavior.

Final combined verification passed 224 relevant UI tests in 22 files (4.04 seconds), 10 E2E host/contract tests, desktop and E2E TypeScript checks, targeted lint, generated protocol parity, line budgets and whitespace checks. The companion-state worker additionally passed 14 native validation tests, including fail-before proof for the new optional feedback fields.

Real production component browser previews in dark and light themes verified agent/model selection, retry, no-effort model selection and the matching attention icon with local dummy data. Ready/pending/error dimensions stayed fixed: floating 372 x 48, expanded dock content 216 x 62, collapsed 52 x 112. Temporary preview entries, tabs and the localhost server were removed. These are browser visual checks, not a native hardware smoke test.

Rebuild native bundles for protocol version 660826683 before testing the updated desktop binary. Run the physical desktop smoke test before release. No commits or pushes were performed by this task.

## Home and picker UI follow-up (2026-11-20)

Home intentionally navigates through `new` to clear the active workspace and focus the Home composer. A sidebar-wide Bot creation wrapper intercepted that action. The wrapper now applies only to the palette's explicit New bot item; the Home button again uses the original navigation callback in both sidebar modes. Dedicated Bot creation actions remain available. Real sidebar regression tests failed in both modes before the fix and pass after it.

This iteration tried using the prompt composer's caption-sized model and effort text in Voice. The user asked to restore main's signal-bar button after previewing that version.

Focused verification passed 98 tests in 12 files, desktop TypeScript, targeted lint, line budgets and whitespace checks. Companion menu assertions now exercise an explicit Bot destination and the separate Create bot action instead of the superseded Tasks sentinel. Full repository suites remain excluded by the user's instruction.

The `voice-picker-final-*.jpg` browser captures in this chat's visualization folder show the earlier text-trigger version.

The floating pill and expanded dock now reuse main's circular `EffortGlyph` trigger. It shows the selected rung as lit bars and shows unlit bars for models that offer no effort settings. Tests reproduced the missing bars in both surfaces and passed with the restored trigger. The shared picker still opens from the button, and the model and effort remain in its accessible name.

The `voice-restored-effort-bars-*-dark.jpg` browser captures use the real floating pill and sidebar with a sample Research partner Bot. Clicking the floating button opened the shared effort panel, and pressing End on the slider updated the trigger to Extra high. The 35 focused tests, desktop TypeScript, targeted lint, line budget and whitespace checks passed.
