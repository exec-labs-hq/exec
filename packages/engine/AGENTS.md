# Audio Engine Subsystem (`exec-audiod`)

Local instructions for agents working within `packages/engine/`.

## Architecture & Responsibilities

- `packages/engine/` contains `exec-audiod`, the native Rust audio engine:
  - Full-duplex audio pipeline.
  - Acoustic Echo Cancellation (AEC).
  - Voice Activity Detection (VAD).
  - Low-latency circular buffering.
- Runs as an independent native binary supervised by the desktop shell.
- Communicates via versioned binary/NDJSON frames over stdio or local domain socket.

## Main Thread & Callback Rules

- Never block audio processing callbacks.
- Never allocate memory, perform file IO, or acquire contended locks inside OS audio render callbacks.
- Never let a Rust panic reach an FFI boundary (`extern "C"`). Always use `catch_unwind`.
- Follow `.agent/rules/reliability.md` for process group teardown and graceful cancellation.

## Modularity & File Size

- Strictly adhere to `.agent/rules/modularity.md`.
- Target file length is **< 300 lines**.
- Keep DSP algorithms, audio capture drivers, and protocol serialization separated.

## Local Verification Gates

```bash
cd packages/engine && cargo fmt --check
cd packages/engine && cargo test
cd packages/engine && cargo clippy --all-targets -- -D warnings
```
