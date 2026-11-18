# Frontend, Studio Skia/WASM & WKWebView Memory Playbook

Reference companion to [`SKILL.md`](../SKILL.md) covering `apps/desktop/ui`, `apps/desktop/vite.config.ts`, `packages/studio`, and macOS `WKWebView` / AppKit hosts in `apps/desktop/src-tauri/src/{auth,companion}`.

---

## 1. Ownership Maps vs. Byte-Bounded Caches in TypeScript

### Ownership State (Do Not Cap by Count/LRU)
- Workspace tab state per conversation (`workspaceTabsByThreadRef`), unsaved editor documents, active PTY runtimes, and open Studio project sessions hold user work.
- Reclaim ownership state **only** when:
  1. The user closes the tab/session, OR
  2. Idle eviction first proves `activeSessions === 0 && inFlightOps === 0 && !isDirty && previewJobSettled`, persists or verifies disk state, and allows transparent re-hydration on next open (`packages/studio/packages/host/src/eviction.ts`).

### Byte-Bounded Caches (`BoundedByteCache`)
When caching decoded media bytes, previews, or fetched blobs (`apps/desktop/ui/features/studio/runtime/bounded-byte-cache.ts`):
- Track `totalBytes` incrementally in $O(1)$.
- **Overwrite Accounting:** When `set(key, nextValue)` replaces an existing `key`, subtract `prevEntry.byteLength` *before* adding `nextByteLength` and refreshing LRU order.
- **Oversize Bypass:** If `nextByteLength > maxBytes` (or `maxBytes <= 0`), do **not** evict the entire cache only to store an entry that still violates the cap; delete any stale entry for `key` and return without caching.
- **Mount-Epoch Guard for Async Producers (`useVoiceSample.ts`):**
  ```ts
  const epochOnStart = mountEpochRef.current;
  const decoded = await audioContext.decodeAudioData(buffer);
  if (mountEpochRef.current !== epochOnStart) {
    // Component unmounted while decoding - discard without repopulating cache!
    return;
  }
  sampleCache.set(voiceId, decoded);
  ```

---

## 2. Cold-Boot Bundle Splitting & Lazy Surfaces

### Vite `manualChunks` Rules (`apps/desktop/vite.config.ts`)
- Match **leaf vendor packages** in `node_modules` (`monaco-editor`, `canvaskit-wasm`, `yoga-layout`, `mermaid`, `pdfjs-dist`, `@xterm/`, `katex`).
- **Trap to Avoid:** Never group an entire workspace package (`packages/studio/`) into a single `manualChunk` if lightweight barrel exports (e.g. pure TypeScript helpers or types) are imported by cold-boot code. Rollup will hoist top-level-await WASM initialization into the shared chunk and pull megabytes into cold boot.
- Split feature public barrels when needed (`public.ts` for lightweight types/shell hooks vs. `canvas-view-public.ts` / `standalone-public.ts` for heavy views) so route shells stay tiny.

### `LazySurface` & On-Demand UI Bundles
- Wrap heavy views with `LazySurface` (`apps/desktop/ui/components/LazySurface.tsx`) backed by `ExecErrorBoundary` and Astryx token-compliant skeletons (`rounded-card`, `rounded-sm`, zero raw hex/`rgba()`).
- **Clear Rejected Singleton Promises:** Any on-demand module loader (`clerk-account-ui.ts`, `canvaskit.ts`, `terminalXterm.ts`) must reset its cached `inflightPromise = null` inside `.catch(...)` so offline/transient failures can recover on retry without restarting the app.

### Pre-Chunk FIFO Admission Queue (`terminalRuntime.ts`)
- When a PTY emits stdout chunks before `import('./terminalXterm')` resolves:
  1. Push raw chunks into a bounded FIFO byte queue (`1 MiB` max; drop oldest bytes with a clear diagnostic marker only if exceeded).
  2. Set `attached = true` and drain queued chunks synchronously right as `xterm` mounts so chunks arriving *during* attach cannot interleave out of order.
  3. Check `disposed` immediately after `await import(...)`; if the pane unmounted while loading, call `terminal.dispose()` immediately and never attach to the detached DOM node.

### Automated Boundary Regression Tests
- Keep `apps/desktop/ui/app/console/__tests__/lazy-chunk-boundaries.test.ts` green whenever changing Vite config or feature barrels: verify built `console.html` and `auth/index.html` contain **zero** static imports or `<link rel="modulepreload">` tags for any heavy vendor chunk.

---

## 3. Studio CanvasKit/Skia WASM & WebGL GPU Lifetimes

### WASM Handle Discipline (`packages/studio/packages/core`)
- Every Emscripten `EmbindObject` (`Paint`, `Path`, `PathEffect`, `Paragraph`, `Image`, `Surface`, `GrDirectContext`) lives on the WASM linear heap outside V8 GC pressure.
- **Transient Handles:** Always wrap `CanvasKit.PathEffect.MakeDash(...)`, temporary `Paint`, `Path`, and `Paragraph` objects in `try { ... } finally { handle.delete(); }`. Note that `paint.setPathEffect(effect)` increments Skia's internal `SkRefCnt`, so deleting the JS `effect` wrapper immediately after `setPathEffect` is safe and prevents leaking wrapper + native ref counts (`strokes.ts`, `renderer/paints.ts`).
- **Transferred Handles:** Document when a wrapper transfers lifetime to a long-lived controller (e.g. `HudController` retaining a `Typeface` until `dispose()`), and delete in `dispose()`.

### Inactive GPU Backing Release & Surface Suspension
- **Render Loop Suspension (`surface/suspension.ts`, `render-loop.ts`):** When a canvas tab is hidden (`document.hidden` or `isRouteActive === false`), cancel pending `requestAnimationFrame` handles immediately (`0` background `rAF`s).
- **WebGL / Skia Surface Release (`renderer/lifecycle.ts`):** After `5s` of continuous inactivity, call `releaseInactiveBacking()` to free the Skia GPU `Surface`, `GrDirectContext` resources, and WebGL drawing buffer while keeping the CPU `CanvasKit` singleton, loaded fonts, and scene graph intact. On next visible render, lazily recreate the WebGL surface at current viewport/DPR.
- **Headless Export Leases (`io/formats/raster/headless.ts`):** Acquire a refcounted lease before headless rasterization inside `try { ... } finally { releaseHeadlessLease(); }` so zero active leases deterministically disposes the offscreen `SkiaRenderer` even when an export throws.
- **Coalesced Preview Persistence (`host/src/preview-job.ts`):** Debounce/max-wait (`5s / 15s`) off-tail preview renders in `committedPreviewRevision` space so rapid edits never queue redundant full-canvas PNG encodes, and `flush()` on `session-close` so closing a project never loses the latest committed preview.

---

## 4. Multi-Window DOM Realms & Native WKWebView Hosts

### Owner-Realm Binding (`packages/studio/packages/input/src/surface/owner-realm.ts`)
- Studio canvases can mount inside the main Console window, standalone popout windows, or isolated frames.
- Resolve `const doc = canvas.ownerDocument` and `const win = doc.defaultView` at attach time.
- Bind `keydown`, `keyup`, `blur`, `visibilitychange`, and the hidden IME `<textarea>` to `doc`/`win` (never global `window`/`document`), and capture `{ doc, win }` in the cleanup closure so unmount removes listeners from the **exact** realm even if `canvas` was already detached from the DOM.

### Secondary WKWebView Lifecycle (`auth/window.rs`, `companion/panel.rs`, `companion/evict.rs`)
- Each live `WKWebView` spawns dedicated `com.apple.WebKit.WebContent` and `com.apple.WebKit.GPU` XPC processes (~50-180 MB `phys_footprint` combined).
- **Lazy Creation (`EXEC_OPT_LAZY_AUTH`):** Do not instantiate the hidden OAuth `auth` WebView on signed-in cold boot; build it on the main thread on first sign-in/re-auth request using a deadlock-free main-thread check (`pthread_main_np() != 0` runs inline; worker threads dispatch and wait).
- **Idle Eviction (`EXEC_OPT_COMPANION_EVICT`):** Destroy hidden companion WebViews after `90s` of inactivity, serialized with show/toggle commands so an eviction task never races with a simultaneous user reveal.
- **AppKit `object_setClass` KVO Invariant (`companion/panel.rs`):** WebKit registers KVO observers on `WKWebView`'s enclosing view hierarchy. Calling `object_setClass` on a view/panel with attached KVO-observed subviews triggers an Objective-C exception/abort. Always:
  1. Record the current `firstResponder` and subview order.
  2. Detach subviews before `object_setClass`.
  3. Reattach subviews in exact order with original frames and restore `makeFirstResponder:` afterward.
