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

## Directory Hierarchy & Folder Map

```text
packages/engine/
├── execd/
│   ├── src/
│   │   ├── main.rs           # Process entry point
│   │   ├── daemon.rs         # Stdio daemon loop & graceful shutdown
│   │   ├── duplex.rs         # Full-duplex audio stream management
│   │   ├── aec.rs            # Acoustic Echo Cancellation DSP
│   │   ├── detect/           # Voice Activity Detection (VAD) algorithms
│   │   ├── ring.rs           # Lock-free circular audio ring buffers
│   │   ├── resample.rs       # Audio sample rate conversion (16kHz / 48kHz)
│   │   ├── protocol.rs       # NDJSON/binary wire frame codec
│   │   └── replay.rs         # Audio session replay and diagnostic captures
│   └── tests/                # Native Rust integration and smoke test suites
└── Cargo.toml                # Crate manifest
```

## Where to Create New Files

1. **New DSP Algorithm or Audio Filter:**
   - Place in `execd/src/<algorithm>.rs`. Must stay **< 250 lines**.
   - Must NOT allocate heap memory or perform I/O during render cycles.
2. **New Wire Protocol Frame:**
   - Add types and serde traits to `execd/src/protocol.rs`.
3. **Integration / Regressive Audio Test:**
   - Place in `execd/tests/<test_name>.rs`.

## Main Thread & Callback Rules

- Never block audio processing callbacks.
- Never allocate memory, perform file IO, or acquire contended locks inside OS audio render callbacks.
- Never let a Rust panic reach an FFI boundary (`extern "C"`). Always use `catch_unwind`.
- Supervise process groups via `TrackedChildGroup` RAII guards.
- Follow [`docs/architecture/reliability.md`](../../docs/architecture/reliability.md) for process group teardown and graceful cancellation.

## Modularity & File Size

- Strictly adhere to [`docs/architecture/modularity.md`](../../docs/architecture/modularity.md).
- Target file length is **< 300 lines**.
- Keep DSP algorithms, audio capture drivers, and protocol serialization separated.

## Local Verification Gates

Run the one parallel gate runner (see `.agents/skills/fast-test-case-verify/SKILL.md`), never the commands one by one:

```bash
bash scripts/agents/agent-verify --only engine-fmt,engine-test,engine-clippy
```

Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
