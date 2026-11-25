# Memory, Lifecycle & Footprint Architecture

This architecture standard governs RAM (`phys_footprint`), GPU/WASM heap, idle CPU/wakeups, SQLite/Postgres storage amplification, and `.app` bundle size across Exec Desktop (`apps/desktop`), Core (`packages/core`), Studio (`packages/studio`), Audio Engine (`packages/engine`), and Cloud API (`services/api`).

For step-by-step implementation patterns and subsystem checklists, load [`.agents/skills/memory-optimization/SKILL.md`](../../.agents/skills/memory-optimization/SKILL.md).

## 1. Ownership State vs. Pure Caches

The most destructive memory optimization bug is treating live user or domain state as an evictable cache.

- **Ownership Maps (Never Evict Arbitrarily):** Live workspace tabs, unsaved buffers, active PTY sessions, open Studio documents with dirty mutations, and in-flight paid media generations own authoritative state. Never attach arbitrary count/LRU caps to ownership maps. Reclaim them only on explicit user close, session completion, or lossless persistence to disk.
- **Pure Caches (Always Bound by Bytes and Epoch):** Derived artifacts that can be deterministically recomputed or re-fetched (decoded audio `AudioBuffer`s, rasterized thumbnails, hydrated media bytes, model alias lookups, GPU textures) must have:
  1. An explicit **byte cap** (accounting accurately when keys are overwritten or deleted, and rejecting or bypassing single entries larger than `maxBytes`).
  2. A **mount or generation epoch guard** so async work completing after unmount/close is discarded immediately instead of repopulating an evicted cache.

## 2. Cold-Boot Bundle & Chunk Isolation

Startup latency and baseline WebKit `phys_footprint` depend on keeping heavy engines off the initial HTML/JS entry graph.

- **Zero Heavy Preloads on Cold Boot:** `console.html` and `auth/index.html` must never eagerly import or `<link rel="modulepreload">` heavy engines (`monaco-editor`, `canvaskit-wasm`, `yoga-layout`, `mermaid`, `pdfjs-dist`, `@xterm/*`, `katex`, or Clerk account management UI).
- **Leaf Vendor Chunk Matching:** In `apps/desktop/vite.config.ts`, `manualChunks` must match narrow leaf packages (for example `canvaskit-wasm` and `yoga-layout`) rather than broad workspace directories so Rollup never pulls pure TypeScript models into top-level-await WASM chunks.
- **Pre-Chunk Admission Queues:** When a UI surface loads its heavy renderer asynchronously (such as `@xterm/xterm`), buffer incoming IPC events in a bounded FIFO byte queue (`1 MiB` cap) and drain in exact arrival order once mounted. If the component unmounts before the dynamic `import()` settles, dispose the loaded instance immediately in the resolution path.
- **Single-Flight Dynamic Imports Must Not Cache Failure:** Singleton loaders for WASM, SDKs, or remote UI bundles must clear their cached promise on rejection so transient failures remain retryable.

## 3. Native, WASM, GPU & Multi-Realm Lifetimes

Garbage collection does not track C++/Rust heap allocations behind WASM handles, WebGL textures, Objective-C views, or OS audio rings.

- **Explicit WASM Handle Ownership:** Delete transient CanvasKit/Skia WASM wrappers (`PathEffect.MakeDash`, `Paragraph`, temporary `Paint`/`Path`/`Surface` objects) inside `try / finally` blocks. Document ownership transfers explicitly (for example when `Font` takes a `Typeface`) to prevent both leaks and double-frees.
- **Inactive GPU Backing Hysteresis:** Hidden or route-inactive canvas surfaces must stop `requestAnimationFrame` loops (`0` hidden `rAF`s) and release WebGL/Skia GPU backings after a bounded hysteresis window (`5s`) while preserving CPU-side scene/font state for layout and hit-testing. Headless export renderers must use refcounted leases released in `finally` blocks and dispose at zero leases.
- **Window & Document Realm Discipline:** Reusable input controllers and hidden IME `<textarea>` nodes must bind to `element.ownerDocument` and `ownerDocument.defaultView` (never global `window`/`document`) and remove listeners from the exact target captured at attach time so popout windows and iframes never leak listeners or lose focus.
- **Secondary WebViews & AppKit Safety:** Auxiliary windows (`auth`, `companion`) create WebViews lazily on demand and evict idle WebViews only behind active-interaction guards. Any Objective-C `object_setClass` swap on an `NSView`/`NSPanel` must detach subviews before KVO class mutation and restore both subview order and `firstResponder` afterward.

## 4. Reversible Child-Process & Daemon Scale-to-Zero

Exec supervises multiple background runtimes (`studio-host`, `harness-host`, `exec-memoryd`, `exec-audiod`).

- **Serialized Lease Admission vs. Retirement:** Idle scale-to-zero (`EXEC_OPT_STUDIO_IDLE`, `EXEC_OPT_HARNESS_IDLE`) must evaluate zero-lease predicates under the **same lock** that admits new leases. A request arriving while a host is mid-shutdown must wait for teardown to finish and transparently boot a fresh generation - never fail fast.
- **Supervisor Coordination:** Always clear `desired` state before initiating an intentional idle stop so background health supervisors do not mistake retirement for a crash and respawn the process.
- **Lazy SDK Loading Inside Node Hosts:** Defer heavy adapter SDK `import()` calls (`@agentclientprotocol/sdk`, `@anthropic-ai/claude-agent-sdk`, MCP runtimes) until the first turn for that harness pack rather than loading every pack at host boot.
- **Event-Driven Workers Over Polling:** Background queues must park on `tokio::sync::Notify` (registering `notified()` *before* checking queue emptiness to prevent lost wakeups) plus `sleep_until` deadlines rather than fixed-interval polling loops. Pre-filter multi-pattern text scans with a compiled `RegexSet`.

## 5. Storage, Streaming & Real-Time Audio Bounds

- **List vs. Detail Projections:** List endpoints and boot snapshots (such as orchestration skills) must project lightweight summaries and fetch full markdown/blob bodies on demand, guarding edit/save UI flows until full detail has hydrated so summary state can never overwrite full content.
- **External-Content FTS & Cooperative SQLite Containment:** Prefer external-content FTS5 (`content='...'`) with triggers and primary-key backfill cursors (`TEXT` PKs survive `VACUUM`; implicit `rowid`s may not when unaliased). On daemon stop, apply a bounded grace window, `sqlite3_interrupt`, and an authorizer write fence that maps interrupted operations to retryable `ServiceUnavailable` errors.
- **Pre-Commit Blob Stores with Lossless Fallback:** Paid media outputs write bytes to content-addressed storage (`SHA-256` verified) *before* committing the idempotency ledger, falling back to inline JSON if blob persistence fails so paid generations are never lost. Binary wire decoders must cap frame headers and chunk sizes before allocating.
- **Real-Time Audio Callback Purity:** CoreAudio callbacks in `exec-audiod` must never lock a `Mutex`, allocate heap memory, perform I/O, or panic across FFI. Optional capture parking (`EXEC_OPT_CAPTURE_PARK`) must realign ring/resampler epochs cleanly on wake.

## 6. Binary Packaging, Stripping & Measurement Discipline

- **Self-Contained Bundles & Stripped Mach-O Binaries:** Bundle internal Node sidecar entrypoints with `esbuild` (verifying boot from a sterile directory outside the monorepo so stray `node_modules` resolution cannot mask missing deps). Extract `.dSYM` archives *before* running `strip -x`, re-sign Mach-O binaries inside-out preserving required entitlements (`entitlements/node.plist`), and record `dladdr` `imageLoadAddress` in `FatalRecorder` so stripped crash stacks symbolicate accurately via `atos -l`.
- **Honest Memory Accounting & Rollback Switches:** Measure macOS `phys_footprint` (`footprint`) and `RSS` (`ps`) as separate series - never sum `RSS` across processes sharing pages, and attribute `com.apple.WebKit.*` XPC helpers per surface under matched session state. Gate new lifecycle policies behind shared `EXEC_OPT_*` switches (`exec_domain::lifecycle_switch` / `packages/core/src/lifecycleSwitch.ts`) so `=0` provides an instant rollback without code revert.

## 7. Canvas Video Rows

Canvas Video adds no resident process, timer or `requestAnimationFrame`. Every row has a probe or a test, and `bash scripts/agents/agent-verify --only video-perf` re-measures them (opt-in, never in `--with-build`).
Evidence is written to `planning/verification/canvas-video/perf/<date>.json`.
Report `phys_footprint` and RSS in separate columns and never sum them. A row that needs hardware or a session the run did not have is `unverified` with the reason, never a guess.

| Row | Budget | Probe |
| --- | --- | --- |
| P1, P2 | cold boot +0 MB, no video chunk, 0 idle rAF and timers | `lazy-chunk-boundaries.test.ts`, `video-performance-probe.ts` |
| P3, P5, P10, P11 | at most 3 `<video>`, 1 `<audio>`, 2 live media on the canvas, 60 clip nodes, 16 MB of ImageBitmaps | `video-performance-probe.ts` (`BUDGETS`), `timeline-virtualization-and-cache.test.tsx` |
| P6, P7, P13 | helper at most 220 MB (200 MB with motion), WebKit helpers at most 330 MB | real `exec-media` under `/usr/bin/time -l` and the 50-export soak |
| P8 | cancel under 2 s in every state, zero `.part` | `run_cancel_tests.rs`, `fault_matrix_tests.rs`, `video-perf.mjs` |
| P9 | audio download, no whole-file buffer | Go `TestAudioHandler200MBStreamingHeapBound` |
| P12, P16 | one derive job, proxy helper at most 80 MB, cache at most 2 GiB | `derive/evict_tests.rs`, `video-perf.mjs` |
| P15 | helper under 0.5 MiB stripped, no ffmpeg or Chrome pack | `video-perf.mjs`, `verify-exec-media-package.mjs` |

AVAssetWriter's network-optimization pass writes `<part>.sb-<id>` beside every `.part` file, about the size of the output. The helper removes those siblings on every exit of `export`, `bounce` and `derive proxy-v1` (a SIGKILL leaves them for the job directory reaper), so the derived cache never holds hidden copies.
