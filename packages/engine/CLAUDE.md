# Audio Engine Subsystem (`exec-audiod`)

@AGENTS.md

## Claude Code Quick Verification

When working on the Rust audio engine:

```bash
cd packages/engine && cargo fmt --check
cd packages/engine && cargo test
cd packages/engine && cargo clippy --all-targets -- -D warnings
```

## Folder Routing & File Creation Guide

- **New DSP Filter / Audio Module:** `execd/src/<name>.rs` (<250L, no heap alloc in render cycles).
- **Protocol Frames:** `execd/src/protocol.rs`.
- **Integration Tests:** `execd/tests/<name>.rs`.

## Key Rules for Claude Code
- Never block audio render callbacks. No memory allocation or file IO inside OS audio callbacks.
- Never let a Rust panic reach an FFI callback boundary.
- Supervise process groups via `TrackedChildGroup` RAII guards.
