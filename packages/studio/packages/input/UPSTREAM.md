# Canvas input provenance

Source: OpenPencil `1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c`.
License: MIT; retained at `../../LICENSE-OPENPENCIL`.

`upstream-files.json` records all 80 source paths, original SHA-256 hashes and
final destinations. Every staged file was verified byte-identical to the pinned
read-only checkout before namespace/path edits. The temporary `upstream/` tree
was removed as S2 requires. SVG assets remain byte-identical.

Port adaptations:

- `@open-pencil/*` becomes `@exec-studio/*`; Vue source aliases become `#input/*`.
- Vue `Ref` types become ordinary `Cell` values. Explicit listener scopes own
  browser/editor subscriptions; change callbacks expose state to React.
- The 579-line input controller is split into session, events, pointer dispatch,
  measurement and padding modules. The public controller owns attach/detach,
  cursor and context menu subscriptions. Geometry cursor generation, move commit
  and resize commit are extracted from oversized copied modules.
- Vue injection context and Vue component exports are replaced by the two
  framework-free factories. Play islands, issues and virtual reference overlays
  remain excluded. Rulers default to visible on this desktop-only surface.
- Supplied CanvasKit replaces the implicit downloader. The upstream GL surface,
  context release, DPR sizing, per-editor render scheduler and font lifecycle
  remain intact. Resize uses a native ResizeObserver with one pending frame.
- Plain drag objects replace Vue's proxy unwrap in resize. Cloneable snapshots,
  preview updates and the upstream commit/undo behavior remain intact.
- DOM text sessions replace Vue watching with editor events and explicit
  textarea listener ownership. IME event algorithms remain source-derived; the
  S7 settlement entry point reuses their commit paths. Caret intervals and focus
  frames are explicitly freed.
- Native image import callbacks receive only source and document placement.
  Raster formats are PNG, JPEG, WEBP and GIF. File paths and media writes remain
  outside this package. In-document component drops retain copied behavior.
- Gesture disposal also cancels wheel/Safari frames and wheel settlement timers.
  Mouse captures, active drawing/rotation/marquee feedback and uncommitted move
  or resize previews are released on detach.
- Graph hit testing no longer requires an unused renderer: selection geometry
  operates on the real scene graph, enabling the specified headless tests.
- Six upstream test suites and their move harness retain every assertion.
  Only package/source aliases and the `bun:test` import become Vitest imports.

Verification evidence:

- Copied gesture suites: 37 passing tests across six files.
- Controller: seven passing synthetic DOM tests, including single-step undo,
  drawing, context coordinates, wheel coalescing, capture disposal and preview
  cancellation. Headless selection and cancellation regressions failed before
  their fixes.
- Text: two passing composition/session lifecycle tests.
- `tsc -p packages/input/tsconfig.json --noEmit` covers source, tests and harness.
- The actual Vite harness stylesheet build regression exposed an unescaped
  decimal class selector in the canonical desktop stylesheet before correction;
  the retained build test passes after the one-line selector correction.
- Real Chromium 156.0.8078.4 QA with Playwright 1.64.0 exercised select, move,
  resize, rotate, frame/rectangle/text drawing, text entry, pan and wheel zoom.
  The graph was independently counted at 2,000 fixture nodes. Apple M3 Pro Metal
  at 1440 x 1000 / DPR 1 rendered 301 frames in 5.0109 seconds: 60.07 fps,
  p95 render 3.8 ms. Four screenshots were captured and visually inspected;
  no browser page errors occurred. The script closes its own server/browser.

The dev harness is an unshipped real-engine surface with a 2,000-node fixture.
Its benchmark counts render calls and reports fps/p95 render duration during
five seconds of panning. Evidence is under
`planning/visual-qa/exec-canvas-input/`. This is an isolated browser rendering;
native WKWebView QA remains part of S14.

## S7 input prerequisites

The section 8 contract additions were recorded before implementation.

- `controller.ts`, `controller/session.ts` and `controller/events.ts` add an
  explicit settlement boundary without replacing listeners or the surface.
  The hidden textarea draft is finalized first without history. Existing
  pointer cancellation rolls back provisional drawing/duplicate batches and
  geometry; captures are released and unfinished pen vertices canceled before
  completed text, nudge and inline edits use the existing recorded actions.
- `text-edit/editing.ts` moves the existing composition-end/input bodies into
  shared internal commit functions. `settleDraft` uses those same functions;
  `text-edit/use.ts` returns this draft-only callback to the controller.
- `guides/input.ts` reads the retained `getShowRulers` callback for ruler hover,
  creation, guide hit exclusion and dropping into a ruler. This replaces the
  upstream check for a nonexistent `EditorState.showRulers` field. Existing
  document guides remain interactive when rulers are hidden.
- `surface/use.ts` forwards contracted ruler and overlay-obstacle getters to
  the copied surface manager. Visibility and obstacle changes affect the next
  frame without recreating CanvasKit, the renderer or the GL surface.
- `types.ts` publishes only these already-contracted additions. All touched
  input source files remain below 300 lines.

The retained behavioral regressions were proven RED before the repair on
2026-10-10: settlement 4 failures, guide visibility 3 failures, text settlement
2 failures with its 2 existing cases passing, and surface options 2 failures.
After repair the four owning files pass 13/13 with no skips. The surface tests
use the real CanvasKit renderer and lifecycle; the Node fixture replaces only
GPU allocation with a real CanvasKit software surface and verifies renderer
identity plus exactly one surface allocation. Shared Studio typecheck passes.
Full verification remains the parent slice checkpoint.

## Focus-boundary repair

The upstream global guide shortcut handler and double-click entry point did not
honor disabled input. The former could also consume Backspace in another
editable field. `controller/events.ts` now checks enabled input, IME composition
and editable targets before guide deletion or measurement shortcuts.
`controller/session.ts` checks enabled input before double-click selection,
text/label editing or padding editing. These are admission guards only; the
copied guide, hit-test and recorded edit algorithms are unchanged.

`focus-fences.test.ts` uses the actual DOM controller and scene graph. Its RED
run on 2026-10-10 had 8 failures and 2 enabled control cases passing. After the
guards, all 10 tests pass with no skips; the source/test/harness typecheck passes.

## Deferred text clipboard repair

The internal `getEditingSession` option was recorded in section 8 before code.
`text-edit/use.ts` supplies the current hidden textarea only while input remains
enabled. `text-edit/clipboard.ts` captures that identity and the TextEditor,
graph and node before its existing clipboard read. A completion must still match
those owners and the active editing node before insertion or caret reset.
Textarea removal already retires this identity; no new cancellation owner,
clipboard listener or copy/cut behavior was added.

The deferred-paste regression exercises DOM keyboard input, the actual Editor
and TextEditor, graph text and normal history. Before repair 4 cases failed and
the successful paste/undo/redo control passed. A detached completion changed
text and restarted one caret timer; switching or re-entering a text session and
pausing also admitted stale writes. After repair all 5 cases pass with no skips,
and the owning source/test/harness typecheck passes. No rendering algorithm is
mocked; the fixture uses the TextEditor's supported state without a renderer.

## Presentation theme and radius repair

Canonical sections 8/8.3 and port-map section 4 were updated before implementation.
The optional retained `getPresentationTheme` getter feeds the copied surface
manager's existing `getRenderState` callback through a pure shallow state
adapter. Only render-state pageColor and rulerTheme change; null/omitted getters
return the exact original editor state. No authored graph, history, renderer or
GL lifecycle algorithm was replaced.

The unshipped harness resolves Exec CSS tokens through browser-computed color
and the copied `parseDisplayableColor`. Its owned theme observer invalidates the
cache and requests an existing render; pagehide releases it. Plain harness CSS
uses the actual `--radius-small` variable instead of the Tailwind inline alias.

The actual browser RED observed identical light floors and zero-radius buttons
in both themes. GREEN follows dark -> light -> dark, with exact editor/state/
undo/renderer/graph identities, authored document bytes, selection, viewport and
history retained. Actual screenshot pixels and browser-computed radius are
checked; no benchmark interactions or calculations changed. Evidence is under
`planning/technical-prds/2026-10-06-exec-canvas/evidence/theme-radius-2026-10-10/`.

The owning surface regression additionally exposed cached upstream ruler paints
remaining customized after a null theme. A fresh omitted-theme baseline and
the retained custom -> null surface compare actual CanvasKit pixels and all four
cached paint colors, including badge text. The surgical copied-core repair is
recorded in the root UPSTREAM.md; the focused test failed before the repair and
passes after it without renderer/surface recreation. All five surface-options
tests pass. Full Studio and master gates remain the parent's slice checkpoint.
