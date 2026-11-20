# Media helper integration

`exec-media.app` is a short-lived macOS media helper invoked exclusively by Rust (`apps/desktop/src-tauri/src/studio/video/helper.rs`).
Full specification: [14-exec-media-helper.md](../../../../planning/technical-prds/2026-11-17-canvas-video/14-exec-media-helper.md).

## Invocation contract

```text
exec-media <mode> --request <abs-request.json> --result <abs-result.json>
```

- Modes: `probe`, `derive`, `frame`, `audio-extract`, `capture`, `check`, `export`, `bounce`. Active modes: `probe`, `derive` (`poster-v1`, `sprite-v1`, `peaks-v1`, `proxy-v1`), `frame`, `capture`, and `check`; remaining modes write `invalid_request` and exit `2`.
- Exit codes: `0` ok, `2` invalid request, `3` failed, `4` cancelled.
- Result file: always written atomically (`<result>.part` then rename) unless terminated by `SIGKILL`.
  - Success: `{"ok":true, ...modeFields}`
  - Failure: `{"ok":false,"code":"<code>","message":"<plain text>"}`
- Progress: stdout carries NDJSON lines `{"event":"progress","phase":"...","pct":0..100}` throttled to at most 4 per second.
- Security: every input path is canonicalized and required to resolve under `request.roots`; every output path must resolve under `jobDir` or `outDir`, otherwise `path_denied`. Unknown request fields fail with `invalid_request`.
- Lifecycle: `SIGTERM` sets the process cancel flag; critical macOS memory pressure cancels with `not_enough_memory`.

## Build, test, and packaging

```text
node scripts/build/test-exec-media.mjs
node scripts/build/build-exec-media.mjs --output /tmp/exec-media.app --architecture arm64 --development
node scripts/build/verify-exec-media-package.mjs --app <Exec.app> --architecture arm64
```

- Compiled with `swiftc -swift-version 5 -warnings-as-errors -O -target <arch>-apple-macosx12.0` against system Swift runtime only.
- Stripped before signing (`strip -x` during helper build; excluded from the outer bundle strip pass in `sign-app-bundle.mjs`).
- Nested at `Exec.app/Contents/Resources/exec-media.app` and signed with identifier `com.exec.app.exec-media` sharing the release team of `Exec.app`.
