# Streaming transcript scroll RCA

Date: 2026-10-14

## Finding

The reported replay has a concrete frontend cause: scrolling away unmounted
the live response, then returning mounted a fresh Markdown reveal animation.
The stream continued accumulating throughout. The scroll handler did not
submit another agent request or reset token data.

This finding was reproduced through real React transcript components and the
installed Markdown implementation. Native Tauri interaction remains a separate
verification limit described below; it is not inferred from component tests.

## Evidence from the original code

1. `model/live-tail.ts` considered the reader away at a bottom gap of 80px.
2. `hooks/useTranscriptLiveTail.ts` stored that result as `isAtLatest`.
3. `components/HarnessThreadView.tsx` passed it to `HarnessThreadLiveTail`.
4. `components/HarnessThreadTimeline.tsx` originally returned `null` when
   `!isAtLatest || tails.length === 0`. This removed the entire live subtree.
5. `hooks/useConversationSync.ts` continued accepting `message_delta` events,
   committing them once per animation frame. `model/stream.ts` appended text
   independently of scroll position.
6. `ThreadAssistantMessage` passed `isStreaming=true` to Astryx Markdown.
   The installed `@astryxdesign/core/src/hooks/useStreamingText.ts` initialized
   `displayedLen` and its ref to zero and returned a prefix of the target text.
   A new mount therefore revealed the retained response from character zero.

The timeline uses normal keyed React rendering. There is no virtualization in
this path. Loading older history requires an explicit button action. Neither
mechanism explains the scroll-triggered replay.

## Related defects reproduced

Automatic following set `autoScrollingRef=true` before its first animation
frame. During two queued frames, the scroll-state function ignored reader
movement. Upward scrolling could therefore be followed by a queued scroll to
the bottom. A test queued two follows, moved from `scrollTop=1400` to `1200`
with `scrollHeight=2000` and `clientHeight=600`, and expected cancellation.
It failed before the fix because following stayed true.

Another test scheduled a follow, changed conversations while reusing the same
scrolling element, then executed the callback. It failed because the old
callback scrolled the new conversation.

Independent implementation review also found that repeated small upward
events could undo a pause inside the 80px threshold. The sequence
`1400 -> 1380 -> 1360 -> 1360` failed against the first implementation.
The final direction rule keeps upward and stationary events paused until
downward movement enters the threshold or the reader explicitly jumps.

## Invariants and implementation rationale

- Reader position must never determine whether received live text exists in
  the transcript. Removing the `isAtLatest` prop and conditional preserves
  the existing Markdown instance, incremental parser and reveal progress.
- Upward reader movement must take precedence over queued automatic follows.
  The hook compares observed positions, cancels tracked frames and clears its
  single queued-follow flag. Generation checks make stale callbacks harmless,
  including callbacks already delivered when cancellation occurs.
- Normal content shrink must not be mistaken for upward input. The previous
  position is clamped to the current maximum scroll position before comparison.
- Conversation changes and unmount must invalidate scheduled following.
  Cleanup is scoped to `conversationId`, and the position baseline is reset.
- A streaming-only response must offer a way to resume following. The viewport
  now exposes an uncounted Jump to latest when a live tail exists while away.
  Existing pending durable counts retain their current label and catch-up path.
- Showing that control must not change transcript geometry. Its zero-height
  sticky container is a direct child of the scroller, outside the transcript's
  gap layout. An opaque token-based surface keeps the floating action readable
  above transcript text. The button remains clickable and keyboard accessible.

No dependency, protocol, agent request, token buffer or persistence rule was
changed. Existing limits of eight tails and 256 KiB per tail remain enforced.
The change keeps the already-bounded live subtree mounted while reading away.
Markdown's animation can continue off-screen; the fix does not claim to remove
all rendering cost or change reveal speed.

## Regression evidence

Single-file failures were recorded before modifying the owning production code:

- `live-tail-scroll-continuity.test.tsx`: the original response element became
  `null` immediately after scrolling away.
- `useTranscriptLiveTail.test.tsx`: upward movement stayed following, and a
  stale callback scrolled a different conversation.
- `TranscriptViewport.test.tsx`: streaming-only Jump to latest was absent.
- The additional repeated-upward test failed before the direction-rule repair.

The tests now cover:

- Real viewport, live renderer, scroll hook and Astryx Markdown, including
  identity of the response, wrapper and existing paragraph across scrolling.
- Continued appended text and unchanged reader position while away.
- Manual return and explicit Jump without replay or loss of visible text.
- Cancellation before and after the first follow frame, repeated small upward
  movement, stationary events, downward resumption, browser-style shrink
  clamping, unmount and conversation changes.
- Real synchronization with mocked IPC: durable completion while away retains
  one live response; Jump inserts one complete durable response and retires its
  matching tail. Late events from a previous conversation are ignored.

The mocked dimensions in these tests prove DOM lifetime and scroll calls;
they do not prove browser layout, physical input timing or native rendering.

## Independent review

Three independent Codex investigations and one read-only Pi investigation
identified the scroll-position unmount. Follow-up reviews checked component
lifetime, synchronization, cancellation, bounded state and layer ownership.
The repeated-upward issue was converted into a failing regression and fixed.
Final source reviews found no remaining actionable findings. Review conclusions
are bounded by the test coverage and native verification limit below.

WebKit verification found an additional layout defect in the first implementation
of the streaming Jump control. Inserting an in-flow row increased content height
from 780 to 820px. A 20px upward wheel moved `scrollTop` from 103 to 83, but scroll
anchoring then moved it to 123 and re-enabled following. A second wheel repeated
the sequence, failing the browser assertion that following remain paused.
Moving the control outside content flow fixed that exact browser scenario:
height remained 780px, upward wheels moved to 83 and 63px, and following stayed
paused. During new text, content height grew from 780 to 844px while the reader's
position and the response element's viewport coordinate stayed unchanged.
The explicit Jump retained the response and existing paragraph nodes and all
already-visible text. There were no browser page errors.

A longer 24-paragraph WebKit run also passed: content height remained 1404px
as the control appeared; two upward wheels changed `scrollTop` from 727 to
707 and 687px without resuming following. While paused in the middle at 427px,
tokens increased content height to 1468px and visible text from 4167 to 4321
characters. Both `scrollTop=427` and the response's top coordinate of -305.75px
stayed unchanged. Jump moved to the new bottom at 791px while retaining the
same response and paragraph nodes and all previously visible text.

The checkout already contained substantial changes. This work preserves them
and limits production edits to transcript rendering, presentation and following.

## Verification status

Focused component, hook and completion integration tests pass (17 tests across
four files). The final focused invocation included these four transcript files
and two Canvas test files temporarily adjusted during verification: 29 tests
passed and one unrelated Canvas test failed, in 8.33 seconds. All 17 transcript
tests passed. The attempted Canvas adjustments were then reverted to preserve
scope. No Canvas production or test changes remain from this investigation.

Real WebKit layout validation passed again after the final opaque button
surface adjustment, with the same measurements reported above and no page
errors. Screenshots were inspected. Temporary preview source was removed;
only its own Vite server was stopped.

The broader `agent-verify` run was stopped on the user's explicit instruction
to run only changed test files. It did not complete, and this report does not
claim that the complete repository verification passes. Before cancellation it
reported two issues in pre-existing Canvas test files, separate from this fix:

- `viewport-memory.test.tsx`: TypeScript rejects a null parent passed to
  `createNode`, which requires a string.
- `canvas-kit-preparation.test.tsx`: the expected retry button is absent.
  Replacing a fixed delay with an assertion wait did not resolve the failure;
  its root cause is unproven and outside this transcript investigation.

Subsequent verification was limited to the explicitly selected files and the
focused browser reproduction. No further full test run was started.

Browser screenshots, measured evidence JSON and the reproducible probe/fixture
are saved under:
`/Users/abdulmaajith/.codex/visualizations/2026/10/14/01a13a8f-017f-77c0-9ba7-a8f8dd59f1d6/`.
To repeat the browser regression, copy the saved preview HTML/TSX back into
`apps/desktop/ui/transcript-scroll-preview/` as `index.html` and `main.tsx`, start
an independent loopback Vite server on port 5187, and run
`transcript-webkit-regression.mjs`. It requires the
installed Playwright WebKit binary. Stop only that server and remove the preview
source afterwards. No preview entry was added to the production build.

Native signed-in QA could not attach: `control.py --dev status` returned a
connection refusal, while an ordinary development stack was already running.
The isolated QA skill prohibits starting a second shared-data dev stack.
The existing user's development session was not restarted or driven.

The exact instruction in
[isolated-desktop-qa/SKILL.md](../.agents/skills/isolated-desktop-qa/SKILL.md) is:
"Do not launch a second ordinary app: `make dev` stops existing dev supervisors
and shares the same data root." This prevents driving a fresh signed-in native
app without interrupting the existing development session; it does not prevent
the isolated WebKit component validation completed here.
