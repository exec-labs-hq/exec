# Exec Studio upstream provenance

Upstream: https://github.com/open-pencil/open-pencil.git
Commit: `1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c`
Date: 2026-10-09
License: MIT, Copyright (c) 2026 Danila Poyarkov and OpenPencil contributors.

The read-only source checkout was clean and at the pinned commit on 2026-10-10.

## Planned changes

| File | Change | Why |
|---|---|---|
| `scene-graph/src/images.ts` `computeImageHash` | SHA-1 (40 hex) via `@noble/hashes/sha1` | Content-addressed media files; Figma-compatible `imageHash` |
| `core/src/canvaskit.ts` | Remove `/// <reference types="vite/client" />`; `locateFile` default `/studio/canvaskit.wasm` in browser; Node path unchanged | Exec bundle paths |
| `core/src/text/web-font/providers.ts`, `core/src/text/web-fonts.ts` | Provider list empty by default; `WebFontFetch` injected as `undefined` | No remote font fetches |
| `core/src/text/fonts.ts` `BUNDLED_FONTS` | Paths under `/studio/fonts/`; host reads from resource dir | Bundled fonts |
| `core/src/icons/**` | Remote iconify fetch disabled; local Lucide set registered | No network in host |
| `core/src/io/formats/fig/export.ts` | Remove Tauri `invoke('build_fig_file')` branch (browser path only) | Exec has no such command |
| `core/src/tools/stock-photo/**` | Not registered in the curated table | Needs third-party keys |
| `core/src/tools/analyze/eval/wrap.ts` | Unchanged, but `eval` is not exposed | Arbitrary code |
| `design-jsx/src/render.ts` `new Function` | Unchanged; host calls it inside `node:vm` (see `@exec-studio/tools/jsx-sandbox.ts`) | Isolation |
| `core/src/editor/create.ts` | Accept `undo` injection (`UndoPort`) so the sync package can supply Yjs-backed undo | Per-actor undo |


Every change above is planned, not applied in S0. Mechanical package/import renaming is also planned.

## Applied changes in S1

- All eight packages were copied with the documented rsync exclusions, then compared byte for byte before renaming. `fork-files.json` records their exact 1,340 files.
- Package/import references were mechanically renamed to `@exec-studio/*`. npm workspace dependency ranges use `*` instead of Bun's `workspace:*`; the external `npm:@open-pencil/yoga-layout@3.3.0-grid.3` dependency is preserved.
- `core/src/canvaskit.ts`: removed the Vite client type reference and pointed browser WASM lookup at `/studio/`; Node lookup is unchanged.
- `core/src/io/formats/fig/export.ts`: removed the upstream app's `build_fig_file` Tauri branch.
- Test helper changes use the `execStudioRoot` package marker, Studio fixture directory, Node `createRequire`, `readFile`, and optional exposed GC. Font tests read the copied core assets. Assertions remain unchanged.
- `vitest.config.ts` maps source aliases; `test/bun-test-shim.ts` maps Bun's test API, conditional suites, timeout configuration, spies, mocks, and three Bun string matchers onto Vitest. Test workers are capped at four and isolated.
- The shim accepts Bun's legacy third-argument test options and object hook timeouts. The Vite test plugin preserves Bun's empty-object CSS module imports in the generated React suite.
- The Vue generation helper resolves dependency directories through their public entries when manifest exports are blocked, and sorts evaluated story exports to match native ESM namespace ordering. Assertions are unchanged.
- `test/worker-setup.ts` adapts `node:worker_threads` to the browser-shaped Worker API Bun provided, and bundles the unchanged upstream worker with esbuild. All seven worker regression cases remain enabled and execute their actual worker code.
- The root typecheck uses TypeScript 7.0.2 with the ESNext library, matching the upstream root's TypeScript 7 generation and covering its guarded `Uint8Array.toHex` use. Copied package compiler metadata is otherwise unchanged.
- Other planned engine behavior changes remain for their owning slices.

Files changed beyond the mechanical rename:

- `packages/core/src/canvaskit.ts`
- `packages/core/src/io/formats/fig/export.ts`
- `packages/core/tests/canvas/constraint-resize.test.ts`
- `packages/core/tests/canvas/instance-scale.test.ts`
- `packages/core/tests/editor/structure/flatten.test.ts`
- `packages/core/tests/helpers/paths.ts`
- `packages/core/tests/io/formats/fig/import/stale-overrides.test.ts`
- `packages/core/tests/io/formats/fig/roundtrip/exhaustive.test.ts`
- `packages/core/tests/io/formats/fig/roundtrip/slots.test.ts`
- `packages/core/tests/io/formats/fig/roundtrip/variables.test.ts`
- `packages/dom-css/tests/export/components/react.test.ts`
- `packages/dom-css/tests/export/components/vue.test.ts`
- `packages/fig/tests/helpers/paths.ts`

## Skipped tests

The following three tests are explicitly skipped because the large `.fig` fixture is not vendored; `.fig` exchange is v1.1:

| File | Test |
|---|---|
| `core/tests/io/formats/fig/import/stale-overrides.test.ts` | opening a file skips overrides against deleted nodes and reports them |
| `core/tests/io/formats/fig/import/stale-overrides.test.ts` | an edited document with instances of deleted components exports and reopens |
| `core/tests/io/formats/fig/roundtrip/variables.test.ts` | material3.fig variables survive round-trip |

All other upstream tests remain enabled. No `bun:sqlite` imports were found in the copied packages.


## Cherry-pick log

No upstream updates applied.

## Applied frame-name contrast repair for S8

- `core/src/canvas/labels/style.ts`: the unselected frame-title foreground
  passes opaque presentation-floor RGB to the existing copied contrast helper.
  Transparent CanvasKit alpha no longer composites a dark floor onto default
  white for this label calculation. Selected color, muted alpha, drawing
  geometry, authored fills and history remain unchanged.
- The clean pinned upstream file was staged byte-identically (SHA-256
  `b805617221d8919a65b250f454b16b725abf78886f805aed6a1fa17191d5f668`).
  Four owning unit tests show one dark-transparent failure and three controls
  before repair, then four passes. The real CanvasKit browser test fails both
  dark passes before repair and passes dark/light/dark afterward, retaining
  artwork/history. All three after screenshots were inspected. Provenance,
  exact adaptation and focused evidence are retained under
  `planning/verification/exec-canvas/s8-frame-title-contrast-2026-10-11/`.
  Native theme proof and full parent verification remain pending.

## Applied browser composition in S7

The owning build now emits declarations for the ten browser packages into
`dist/declarations`; the privileged Host/project/tools packages remain outside
that composite graph. Incremental metadata resides beside those outputs so
dependency storage shared by isolated checkouts cannot borrow another build's
cache. Desktop retains its compiler settings and consumes this
project through a reference. The copied Yoga entry stays byte-identical; the
Desktop build lowers its asynchronous initialization through the pinned build
plugin while preserving the existing Safari 13 / Chrome 105 targets.

The Exec-authored input surface forwards optional `onViewportResize` through
its existing mount/resize owner. It adds no observer or frame loop. Its owning
resize regression covers coalescing, unchanged viewport state and retirement.
The source-copy and adaptation manifests, browser boundary RED/GREEN and actual
release-build evidence are retained under
`planning/verification/exec-canvas/private-s7-build-2026-10-10/`.

- S4: `scene-graph/src/images.ts` uses pure-browser SHA-1 (`@noble/hashes`) for native content-address agreement. A known-vector regression failed before the change.
- Security dependency override: `image-size` 2.0.3 fixes GHSA-5p2g-fcmc-qvqq / GHSA-w3rx-r6r6-pgpr in copied core PPTX dependencies. A zero-sized ICNS worker regression exhausted its bounded heap before the patch. No PPTX or engine source was rewritten for this override.

## Applied changes in S3

The sync port's byte-copy inventory and adaptations are recorded in
[`packages/sync/UPSTREAM.md`](packages/sync/UPSTREAM.md) and `provenance.json`.
The contracted UndoPort seam changes only `scene-graph/src/undo.ts`,
`core/src/editor/types.ts`, and `core/src/editor/create.ts`; absent injection
keeps the existing upstream UndoManager.

## Applied commit ordering repairs for S7

- `core/src/editor/node-preview.ts`: moved the existing final-delta publication
  before `undo.push`. The retained regression observes the history callback and
  complete root/layout-child graph events, then verifies one-step undo/redo.
  Before repair the observer saw no delta: 11 passed, 1 failed. After repair all
  12 tests in `core/tests/editor/node-preview.test.ts` passed.
- `core/src/editor/shapes/pen.ts`: wrapped creation/final vector fields in the
  existing `undo.runBatch`, then recorded those fields through the copied
  `commitNodeUpdate` action. No geometry or history algorithm was rewritten.
  The commit callback and an independent default-history redo regression both
  failed with a null vector network and initial stroke weight before repair.
  After repair all 4 tests in `core/tests/editor/undo/create-shape.test.ts` passed.
- The three retained tests add behavioral coverage to those two upstream test
  files. No existing assertion was removed or relaxed. Focused runs occurred on
  2026-10-10; full Studio/master verification remains the parent slice checkpoint.

## Applied presentation fallback repair for S2

- `core/src/canvas/renderer/paints.ts`: the internal `resetRulerPaintColors`
  helper copies exactly the four default color assignments already present in
  upstream initialization. The staged upstream file was byte-identical to
  commit `1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c`, SHA-256
  `74d3e6ea846d0b8e1fbe7a32dd0f8639f3290e9ebdec61f6b23e46c0d610237a`.
  Initialization, paint allocation and all default colors remain unchanged.
- `core/src/canvas/rulers.ts`: its existing custom-theme conditional now resets
  the background, ticks, text and badge text paints when the theme is null.
  Ruler geometry and draw calls remain copied and unchanged. This honors the
  already-recorded section 8.3 presentation fallback contract.
- The real CanvasKit software surface regression compares custom-theme -> null
  against a fresh omitted-theme baseline, including the actual ruler pixel and
  all four cached paint colors. Before repair one new test failed while four
  existing tests passed. After repair all five pass. The original editor state,
  undo, renderer and surface identities and allocation count are preserved.
  Byte-copy provenance and focused RED/GREEN evidence are retained under
  `planning/technical-prds/2026-10-06-exec-canvas/evidence/ruler-fallback-2026-10-10/`.

## Approved S8 Inspector and LayerTree helper extracts

The additional read-only Vue-source exceptions were approved explicitly and
recorded in port-map 0.4 and contracts 8.4/11.11 before extraction. Their pin is
`1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c`. Only the listed statements and
structural signature/package adaptations are retained; there is no Vue runtime.

| Destination | Original source | Inclusive retained spans |
|---|---|---|
| input/src/controls/layout/align-cells.ts | vue/src/controls/layout/helpers.ts | 23, 38-48, 50-60 |
| input/src/controls/layout/grid-tracks.ts | vue/src/controls/layout/helpers.ts | 25, 87-91, 93-120 |
| input/src/controls/effects/type-rule.ts | vue/src/controls/effects/helpers.ts | 9, 27-29, 90-106 |
| input/src/controls/stroke/geometry.ts | vue/src/controls/stroke/helpers.ts | 25-43, 50-55, 77-135 |
| input/src/controls/stroke/sides.ts | vue/src/controls/stroke/helpers.ts | 12-21, 23, 137-264 |
| Desktop studio/model/upstream/layer-drag-dispatch.ts | vue/src/primitives/LayerTree/useLayerDrag.ts | 14, 25, 116-118, 120, 122-127, 129-138, 140-142 |

### Whole-file approved S8 helper copies (verified 2026-10-11)

Each source SHA-256 was recomputed against the read-only pinned checkout before copying.
`evaluate.ts` is byte-identical. `layers/model.ts` and `layers/types.ts` differ only by the
recorded package-import rename and the type-only context import redirect.
Their upstream tests were copied with aliases adapted only.

| Destination | Original source | Source SHA-256 |
|---|---|---|
| input/src/controls/number-expression/evaluate.ts | vue/src/controls/number-expression/evaluate.ts | ee252069df9a1a7cc4195ad216c2e4e6b9fa2fb7b6d04dfb3b415d69a885c3aa |
| input/src/layers/model.ts | vue/src/primitives/LayerTree/model.ts | f7f6fbe80d4b08881694479576be96f3c6b2d8495b77e2b0cc140b3a811f0ae5 |
| input/src/layers/types.ts | vue/src/primitives/LayerTree/context.ts (declarations only) | 7be135893c6219fe350ec5728d32d0c4ee06f29826ccdcc8bbf90da43eb26561 |
| input/tests/layers/model.test.ts | vue/tests/primitives/LayerTree/model.test.ts | f12b1ba0f7d6704ac25092a1390b0bea75c22707105dd513f59ed9bc57a21fb3 |
| input/tests/controls/number-expression.test.ts | tests/engine/vue/controls/number-expression.test.ts | 2f390f9621c2371e759cb1f84de197181a1c3e3646b60ca2842ba680c90b4a4d |
| core/src/exec-frame-presets.ts (five records) | src/app/editor/frame-presets.ts | e43e09edc82cb24dc0a6968e828dbf8fef440460c38cf67b1ce472855b8acc1b |

The five preset records (desktop, macbook-air, ipad-pro-11, iphone-16, android-compact) were compared
field by field against the pinned source; `core/package.json` exports the new subpath.

The nested `updateType` keeps its original `patch(index, changes)` call. Mutable
value handles preserve the original three layer-drag resets. Function bodies,
constant initializers and retained type bodies were compared as exact TypeScript
non-trivia tokens against the pinned files, including nested closure statements.
The Inspector feature must guard current effect indices and keep original stroke
preview targets until commit/cancellation; these wrappers remain separate work.

## Planned S8 media hydration adaptations

Canonical contracts 8.6 and the port-map media supplement were recorded before implementation. The following copied files may receive only the optional image-demand/cache conditions, physical preview accounting, the recorded fixture budget or one-word export described there:

- `core/src/canvas/renderer.ts`
- `core/src/canvas/renderer/lifecycle.ts`
- `core/src/canvas/renderer/pipeline.ts`
- `core/src/canvas/scene.ts`
- `core/src/canvas/fills.ts`
- `core/src/canvas/images/previews.ts`
- `core/src/editor/types.ts`
- `core/src/editor/create.ts`
- `core/tests/canvas/images/previews.test.ts`
- `core/src/io/formats/raster/render.ts`

The new rendered-image-hashes helper must copy existing renderer paint logic through verified staging. Ordinary rendering without the optional callbacks remains unchanged. The media owner and range driver are Exec integration code. Implementation, actual missing-image regression and performance acceptance remain pending.

## Applied S8 media hydration adaptations

Changed copied files (each edit is optional-callback or accounting only; defaults without the callbacks are unchanged):

- `core/src/canvas/renderer.ts`: adds `onImageDemand`, `imageDemandActive` and `imageDemandMode` fields.
- `core/src/canvas/renderer/lifecycle.ts`: `destroyRenderer` clears the three fields.
- `core/src/canvas/renderer/pipeline.ts`: `render()` sets `imageDemandMode` for non-overlay layers, `getSceneRenderPolicy` draws uncached in demand mode, `renderSceneToCanvas` saves and restores the mode, and `renderFromEditorState` releases stale document previews before evaluating declared preview demand.
- `core/src/canvas/scene.ts`: `renderShape` takes the uncached path in demand mode.
- `core/src/canvas/fills.ts`: `applyImageFill` reports demanded hashes with their graph, notifies once on threshold crossing, and switches to previews mid-frame once declared demand crosses the threshold in demand mode.
- `core/src/canvas/images/previews.ts`: one total-weight cache, held and active source bytes, active pixel budget, pixel and declared-size providers, shared preview thresholds, and graph-scoped `DeclaredImageDemand`. The admission loop in `drain()` also stops when the queue head does not fit, so a non-fitting head waits for a running decode instead of spinning.
- `core/src/canvas/images/cache.ts`, `core/src/io/formats/raster/headless.ts`: export renderers bound `imageCache` to `ONE_SHOT_IMAGE_CACHE_BYTES` (`64 MiB`).
- `core/src/editor/types.ts`, `core/src/editor/create.ts`: optional `onImageDemand`, `imageDemandActive`, `imagePixels`, and standalone-capable `imageSize` passed to each canvas renderer.
- `core/src/io/formats/raster/render.ts`: one-word `export` of `nodeNeedsSceneBackdrop`.
- `core/tests/canvas/images/previews.test.ts`: the single recorded constructor argument of the first preview test is 11 (total weight) instead of 10.

New Exec-authored files: `core/src/canvas/images/declared-demand.ts`, `core/src/canvas/images/preview-thresholds.ts`, `core/src/io/rendered-image-hashes.ts`, `core/tests/canvas/images/declared-demand.test.ts`, `core/tests/canvas/images/preview-retention.test.ts`, `core/tests/canvas/images/rendered-image-hashes.test.ts`, `core/tests/headless-image-cache.test.ts`.

## Applied S8 bounded clipboard decoder injection

Changed copied files (each edit is an optional parameter; omitting it keeps the exact upstream decompression):

- `fig/src/clipboard/import.ts`: `parseFigmaClipboard(html, decode?)` routes the schema chunk and the data chunk through the callback and rethrows `ClipboardLimitError` instead of returning null.
- `fig/src/clipboard/index.ts`: exports `ClipboardLimitError` and `ClipboardDecode`.
- `core/src/clipboard/openpencil.ts`: `parseOpenPencilClipboard(html, decode?)` uses the callback for the Deflate step and never treats a `ClipboardLimitError` as the legacy raw fallback or as malformed data.
- `core/src/clipboard.ts`: re-exports `ClipboardLimitError` and `ClipboardDecode`.
- `core/src/editor/clipboard.ts`: `PasteOptions.decodeCompressed` forwards the callback to both parsers.

New Exec-authored files: `fig/src/clipboard/decode.ts`, `core/tests/clipboard/decode-seam.test.ts`.

## Applied font lifetime repairs (2026-10-12)

Contracts 14.2.12 and the port-map rows were recorded before these adaptations.
The pinned, clean source files were copied byte-identically into the retained
`font-lifetime/upstream/` evidence before editing:

| Copied file | Upstream SHA-256 | Narrow adaptation |
|---|---|---|
| `core/src/profiler/hud-controller.ts` | `129ddc69928c7cf1a17482b6e3abb5ae4bd41fbc1e2dfc1006a39a9dc0a43be7` | Release the owned Typeface after updating an existing HUD on replacement, or after HUD destruction; retain it for lazy HUD creation and repeated publication. |
| `core/src/text/fonts.ts` | `41f94a91997994b638451a76dcbe87bf768ee511178e437caa7e24686c84a48a` | Return the existing handled browser registration's face/null completion, preserving descriptor mapping, load, add and warning behavior; nonbrowser returns resolved null. |
| `core/src/canvas/renderer/fonts.ts` | `58bfc096e2dd8933bf1465061ec761561b676636f3413aa2a44320e76bf955c4` | Route only the immutable section-title browser registration through the new bounded helper; detach the exact non-null replaced provider before deletion while preserving every other renderer's provider. |

The Exec-authored `core/src/canvas/renderer/section-title-browser-font.ts` holds
one pending/completed fixed-asset registration, retries after failure/removal,
and leaves other families and styles unchanged. The actual CanvasKit and browser
registration regression files are `core/tests/canvas/fonts-lifetime.test.ts`
and `core/tests/canvas/section-title-browser-font.test.ts`. Their unchanged final
tests fail before repair (9 failures, 1 late-destroy control passes), then pass
10/10. Exact baselines, upstream copies, patches, hashes and focused outputs are
under `planning/verification/exec-canvas/continuation-2026-10-12-performance/font-lifetime/`.
These prove deterministic lifetime release and bounded title registration;
native startup/FPS and full parent verification remain separate.

The separately retained `font-lifetime/provider-retirement/` regression proves
the exact two-renderer reload/close path returns no stale provider. It fails
before the three-line non-null detach adaptation (1 failure, 5 controls pass),
then the unchanged six owning tests pass. Earlier font-lifetime evidence is
preserved independently. No null detach occurs in production reload handling.

The adjacent native retirement repairs were authorized in contracts14.2.12
and the port-map before production edits. `core/src/canvas/renderer/fonts.ts`
deletes the exact replaced FontMgr before its existing FromData assignment.
`core/src/canvas/renderer/lifecycle.ts` guards its existing detach call with
the captured provider's non-null check, preserving every other teardown step.
The pinned lifecycle source SHA-256 is
`aa711318450ff9653a35ad3529cb20c1dad732f8ce12a41f625292d39616d0f4`;
byte-identical upstream copies are retained with source baselines and hashes
under `font-lifetime/adjacent-retirement/`. Two actual CanvasKit owning
regressions fail before the two-line source repair (2 failures, 6 controls
pass), then the identical eight tests pass. These prove replaced FontMgr
release and preservation of another pane's provider when a never-loaded
renderer retires; no startup/FPS or process RSS improvement is claimed.

## Applied empty-label allocation repair (2026-10-12)

Contract14.2.16 and port-map section3 precede the one-line early return in
`core/src/canvas/labels/cache.ts`. Its pinned upstream SHA-256 is
`c946240d2c6a0248e648be87da881108fa5112857aab46acc11f6e662b6f36c3`;
the prior fork differs only by the approved package import mapping. Exact
upstream/baseline bytes and patches are retained in
`planning/verification/exec-canvas/continuation-2026-10-12-performance/render-empty-labels/`.
The same newly allocated empty result returns before the existing geometry
factory when there are no cached labels. All nonempty geometry, viewport,
preview, metadata, invalidation and drawing statements remain unchanged.
The real CanvasKit/editor owning regression fails before repair on four
unnecessary factory calls per stationary/pan/zoom frame, then passes3/3 with
zero calls and twelve identical pixel SHA controls. This proves avoided
allocations and unchanged software-rendered pixels; native FPS and CPU
acceptance remain separate.

## Applied immutable codec field repair (2026-10-12)

Contract14.2.17 and port-map section5 precede an import and two loop-call
substitutions in the already copied `sync/src/codec.ts`, derived from pinned
`src/app/collab/node-codec.ts`. The new14-line Exec-authored
`sync/src/clone-node-field.ts` returns only immutable scalar values directly;
all compound/unsupported values retain the original structuredClone call.
No copied normalization, field exclusion or override rule changes. Exact
upstream/pre-fix bytes, the copied test-only differential baseline, surgical
patches and hashes are retained in
`planning/verification/exec-canvas/continuation-2026-10-12-performance/codec-primitive-cloning/`.
The identical actual-codec owning regression goes from1fail/4pass with232
primitive serializer calls to5/5 passing and zero such calls. Compound
ownership, typed buffers, cycles, boxed values, collections, scalar edge
values and unsupported errors retain original semantics. Native latency,
CPU/RSS and FPS acceptance are separate.

## Applied failed GPU initialization retirement (2026-10-12)

Contract 14.2.20 and the port-map surface row precede this adaptation of
`input/src/surface/gl-surface.ts`, copied from pinned
`packages/vue/src/canvas/surface/gl-surface.ts`. Two initialization refusal
paths now use the existing releaseWebGLContext owner instead of directly
unregistering a context; the return-value comment names the correct owner.
Presentation, success, resize, reusable-context and lifecycle logic are
unchanged. Exact upstream/fork/vendor bytes, candidate patch, hashes and
focused owning evidence are retained under
`planning/verification/exec-canvas/continuation-2026-10-12-performance/gpu-initialization-retirement/`.
The actual surface/presentation/release functions have two retained-context
assertion failures before repair and six passing controls; the identical eight
owning cases pass after repair, with the unavailable Node WebGL allocation
boundary replaced, matching the installed CanvasKit current-context/delete
behavior. This proves context/reference ownership, not native RSS, garbage
collection timing, startup latency or FPS improvement. Full parent
verification and native performance acceptance remain separate.

## Applied unchanged Canvas resize guard (2026-10-12)

Contract 14.2.23 and the port-map surface row precede the narrow adaptation
of `input/src/surface/lifecycle.ts`, copied from pinned
`packages/vue/src/canvas/surface/lifecycle.ts`. The existing manager captures
only its last-sized canvas identity and fixed CSS/DPR/backing-size tuple after
actual sizing, clears them at destruction and preserves an existing surface
when the same element, all sizes and wanted/actual presentation agree.
Changed CSS, DPR, backing drift, canvas identity and presentation retain
original sizing, viewport reporting, allocation, fallback and rendering.
The original resize controls remain unchanged. Exact upstream/fork bytes,
patches, hashes and actual CanvasKit owning evidence are retained under
`planning/verification/exec-canvas/continuation-2026-10-12-performance/resize-same-size/`.
The actual observer/manager/renderer regression first fails on redundant
surface replacement and its native Surface/Picture deletion, with unchanged
rendered pixels and six passing controls; the identical eight owning cases
pass after repair. Only unavailable Node WebGL,
display and browser-font boundaries are replaced by its fixture; no
production font acquisition or renderer method is replaced. No public
interface, observer, registry, render loop, benchmark or threshold changes.
Avoided allocation proof is separate from native CPU, RSS, latency and FPS
acceptance and final parent verification.
