# Exec Canvas input

Framework-free ports of OpenPencil's canvas input and surface ownership.
Public interfaces are recorded in Exec Canvas contracts section 8.

Run the unshipped vanilla harness from `packages/studio`:

```bash
npm exec vite -- --config packages/input/dev/vite.config.ts
```

Open `http://127.0.0.1:5187`. The fixture contains 2,000 rectangles. Select and
drag nodes; use selection handles to resize and rotate. Tools support frame,
rectangle, text and pen drawing. Use H or hold Space to pan, and modifier-wheel
to zoom. Double-click a text node to edit through the hidden IME textarea.

The performance button pans the actual scene for five seconds and reports
rendered-frame fps and p95 render duration. Browser automation can inspect
`window.__execCanvasHarness` for the editor, input, surface and benchmark.
Capture actual results together with browser, hardware and viewport details.

`UPSTREAM.md` and `upstream-files.json` retain source provenance and port changes.

Run the isolated Chromium done check from `packages/studio`:

```bash
npm exec playwright -- install chromium
node packages/input/dev/qa.mjs
```

This owns and closes its browser and local server. It uses a new browser profile,
drives actual mouse/keyboard input, and saves screenshots/measurements under
`.qa-output/exec-canvas-input/` (git-ignored).
