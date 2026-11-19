---
name: memory-optimization
description: >-
  Enforce memory footprint, bundle size, lazy-loading, GPU/WASM handle lifetime,
  WebKit/process scale-to-zero, bounded caching, SQLite/Postgres payload projection,
  and real-time audio allocation discipline across Exec. Activate whenever adding or
  editing caches, Maps/Sets/queues, npm/Cargo dependencies, Vite/esbuild bundles,
  React/WebView lifecycles, Studio CanvasKit/Skia/WebGL rendering, child processes or
  daemons, background workers, audio pipelines, or large IPC/HTTP/SQL payloads.
---

# Skill: Memory, Lifecycle & Footprint Optimization

Use this skill alongside the always-on invariant in [`AGENTS.md`](../../../AGENTS.md) and [`docs/architecture/footprint.md`](../../../docs/architecture/footprint.md) to keep Exec fast, leak-free, and small on disk and in RAM (`phys_footprint`).

## Deep Subsystem Playbooks (Load Only What Your Task Touches)

- **React UI, Vite Chunks, WKWebView, Studio Skia/WASM & WebGL:** [`references/frontend-studio-webkit.md`](references/frontend-studio-webkit.md)
- **Rust Daemons, Node Hosts, SQLite/Postgres, CoreAudio & macOS Packaging:** [`references/rust-node-db-audio-packaging.md`](references/rust-node-db-audio-packaging.md)

---

## 1. Fast Pre-Edit Triage (Run Before Writing Code)

Ask these six questions on every non-trivial change:

1. **Ownership or Cache?** Does this `Map`, `Set`, `Vec`, slice, or store hold *authoritative live state* (tabs, unsaved edits, active sessions, paid outputs) or *recomputable/refetchable data*?
   - Authoritative state -> **Never** apply arbitrary count/LRU eviction; clean up deterministically on close/dispose.
   - Cache -> Enforce an explicit **byte budget** (`BoundedByteCache`), subtract old byte size on key overwrite, skip items exceeding `maxBytes`, and guard async writes with a mount/session epoch.
2. **Cold-Boot Weight?** Does this import add code to `console.html`, `auth/index.html`, `harness-host` boot, or `exec-daemon` startup?
   - Heavy UI (`monaco-editor`, `canvaskit-wasm`, `yoga-layout`, `mermaid`, `pdfjs-dist`, `@xterm/*`, `katex`, Clerk account UI) and heavy Node SDKs must load via dynamic `import()` on first use.
3. **Non-GC / External Resource?** Does this allocate a Skia/WASM object, WebGL context/texture, `AudioContext`, `ObjectURL`, `ResizeObserver`, DOM listener, timer, `ChildProcess`, socket, or SQLite statement?
   - Pair every acquisition with deterministic teardown (`try/finally`, `AbortController`, mount-epoch check after `await`, or RAII `Drop`).
4. **Async Unmount / Stale Race?** What happens if the component unmounts, the user switches selection (`Skill A -> Skill B`), or the host retires *while* an `await` or IPC call is in flight?
   - Capture an epoch/request token before `await`; if stale or unmounted on resolution, dispose any newly created resource immediately and do not mutate state.
5. **Payload Amplification?** Are we transferring or indexing full blobs/bodies when only summaries or projections are needed, or buffering unbounded streams in RAM?
   - Split summary vs. detail endpoints, bound wire frame sizes before allocation, and use external-content FTS5 (`content='...'`) instead of duplicating text tables.
6. **Idle Cost?** When the user stops interacting for 60s-5m, what stays resident or polling?
   - `0` hidden `rAF` loops, `0` idle polling timers (`Notify` + `sleep_until` instead), GPU backings released after hysteresis, and idle child hosts scaled to zero behind zero-lease locks.

---

## 2. The 8 Non-Negotiable Memory & Reliability Laws

### Law 1: Never Evict Live Ownership State; Always Byte-Bound Pure Caches
- **Anti-pattern:** Putting an LRU cap (e.g. `max = 20`) on `workspaceTabsByThread`, open Studio projects with unsaved mutations, active terminal sessions, or unpersisted paid media outputs. That causes silent user data loss.
- **Required pattern:** Separate display/hydration caches (evictable at any time by byte cap) from authoritative document/session state (evicted only after clean close or verified disk persistence).

### Law 2: Keep Cold Boot Sterile & Guard Chunk Boundaries with Tests
- Wrap heavy React views in `LazySurface` (`React.lazy` + retryable `ExecErrorBoundary` + geometry-stable Astryx skeleton).
- In `apps/desktop/vite.config.ts`, match leaf vendor packages (`canvaskit-wasm`, `yoga-layout`, `monaco-editor`, `mermaid`, `pdfjs-dist`, `@xterm/`, `katex`) in `manualChunks`. Never match broad internal feature folders that mix lightweight models with WASM top-level-await modules.
- When deferring an interactive renderer (e.g. Terminal `xterm`), admit early IPC data into a bounded FIFO byte queue (`1 MiB`) and flush in order on attach so lazy loading never drops early output.
- Clear cached singleton promises on rejection (`promise = null` in `.catch(...)`) so transient network/chunk/WASM init errors do not permanently poison the session.

### Law 3: Deterministic WASM, WebGL, Audio & Realm Cleanup
- **CanvasKit / Skia WASM:** JavaScript GC never frees Emscripten C++ heap objects automatically in time. Delete transient `PathEffect`, `Paragraph`, `Paint`, `Path`, `Image`, and `Surface` handles in `try/finally`. Never delete a handle whose ownership was transferred to a live owner until that owner is deleted.
- **Inactive GPU Backings:** Release WebGL contexts and Skia GPU surfaces after bounded inactivity (`5s` hidden) and recreate transparently on next visible render at current DPR/viewport dimensions. Use `try/finally` lease guards on headless export renderers so zero leases disposes the renderer even on error.
- **Multi-Window DOM Realms:** Attach keyboard/blur/pointer listeners and hidden `<textarea>` elements to `canvas.ownerDocument` / `ownerDocument.defaultView`, store the exact target reference at attach time, and remove from that stored reference on dispose.

### Law 4: Race-Free Scale-to-Zero for Child Hosts & WebViews
- **Lock Invariant:** Check `active_leases == 0 && idle_elapsed >= threshold` under the **exact same mutex** that increments `active_leases` for incoming requests.
- **Mid-Shutdown Admission:** If a request arrives while a host or WebView is tearing down, await the in-flight teardown future and then boot a fresh generation cleanly.
- **Health Supervisor Coordination:** Set `desired = false` (or retire the generation token) *before* stopping the child process so health monitors do not treat intentional idle retirement as an unexpected crash.

### Law 5: Zero-Allocation Real-Time Audio & Panic-Safe FFI
- Inside CoreAudio render/capture callbacks (`packages/engine/execd`) and Objective-C/AppKit FFI callbacks (`apps/desktop/src-tauri`):
  - **Forbidden:** `Mutex::lock`, `Vec::push` / `Box::new` / `String` formatting, syscalls/logging I/O, and panics crossing `extern "C"`.
  - **Required:** Pre-allocated lock-free SPSC rings, `Atomic*` flags, `catch_unwind` or `abort`/non-unwinding boundaries where appropriate, and subview detach + `firstResponder` restoration around AppKit `object_setClass`.

### Law 6: Summary/Detail Hydration Safety (Never Clobber Unloaded Detail)
- When a list endpoint returns lightweight summaries (`EXEC_OPT_SKILLS_SUMMARY`), disable or gate "Save" / full-body mutation actions until the detail fetch for the selected item ID resolves, and guard detail responses with a request/selection sequence check so clicking `Item A -> Item B` never applies `A`'s stale response onto `B`.

### Law 7: Bounded Wire Framing, Cooperative DB Stop & Durable Paid Blobs
- Validate magic bytes, version, and max frame byte length *before* allocating buffers when decoding binary streams (`outputs_binary.rs`, `media/binary.go`).
- Gate irreversible SQLite schema migrations behind explicit rollout switches until cutover is ready; use cooperative `sqlite3_interrupt` + authorizer write fencing on stop and classify interrupted queries as retryable `ServiceUnavailable`.
- For paid cloud generations, persist blobs before committing idempotency state and fall back to inline JSON if blob write fails so paid user outputs are never lost.

### Law 8: Strip Only After Archiving `.dSYM` & Measure `phys_footprint` Honestly
- Extract `.dSYM` bundles via `dsymutil` *before* running `strip -x` on release Mach-O binaries and `node`, re-sign inside-out preserving entitlements (`node.plist`), and keep `dladdr` `imageLoadAddress` in `FatalRecorder` for `atos -l` symbolication.
- Report `footprint` (`phys_footprint`) and `ps` (`RSS`) as separate columns in matched app states. Never sum `RSS` across processes sharing dynamic libraries, and always include `com.apple.WebKit.WebContent` and `com.apple.WebKit.GPU` helpers.

---

## 3. Verification Checklist Before Marking Memory/Footprint Work Done

1. Run only the targeted unit/regression test file you touched while iterating (`fast-test-case-verify`).
2. If you touched Vite imports or `manualChunks`, run `apps/desktop/ui/app/console/__tests__/lazy-chunk-boundaries.test.ts`.
3. If you touched `packages/core` bundling or SDK imports, run `packages/core/test/harnessBundleLaziness.test.ts` and `packages/core/test/bundledEntrypoints.test.ts`.
4. Check modularity (`< 300` lines on new files, zero growth on `>= 300`-line files): `node scripts/agents/check-line-counts.mjs`.
5. Run the parallel gate once before completion: `bash scripts/agents/agent-verify` (add `--with-build` when modifying bundling, stripping, entitlements, or Tauri packaging).
