# Exec Current Plan

This document records the current architecture, open work, and verification gates for the active Exec stack.
Older rebuild history lives in git history and the local planning workspace.

## 1. Current Architecture

Exec has four runtime layers.

```
clients: Tauri desktop windows and design harnesses
    |
typed Tauri commands and host protocols
    |
Harness Host: vendor coding-harness packs and protocol adapters
Voice Input Host: realtime voice transport and final transcription
    |
engine protocol
    |
execd: full-duplex audio, echo cancellation, VAD, playback flush, replay fixtures
```

The realtime voice path is the only voice path.
Audio enters through execd, is forwarded to a realtime host, and host audio returns to execd for playback.
Coding harnesses retain their own native commands, models, tool behavior, and approval semantics.
The desktop host validates events and makes the normalized event history durable.

The old provider-split voice path has been retired.
Do not reintroduce separate provider adapters for recognition or playback synthesis.
Do not add prompt tags or desktop transcript channels for voice turns.
Text remains the fallback when realtime voice is unavailable.

## 2. Package Map

| Area | Path | Responsibility |
|---|---|---|
| Core | `packages/core` | Harness Host packs, Voice Input Host, host protocols |
| Engine | `packages/engine` | execd audio daemon, echo cancellation, VAD, turn facts, replay fixtures |
| Memory | `packages/memory` | execm local memory engine |
| Desktop | `apps/desktop` | Tauri shell, React windows, host bridges, local SQLite ledger |
| API | `services/api` | Auth, hosted inference gateway, realtime secret minting, usage ledger |

## 3. Voice Invariants

- Exactly one voice path exists: execd plus a realtime host.
- Provider keys stay server-side.
- The Voice Input Host receives only short-lived realtime client material or host-resolved configuration.
- The Rust desktop host remains the sole SQLite writer.
- Neither TypeScript host opens the desktop database directly.
- Barge-in flushes local playback before asking the realtime host to cancel.
- The Harness Host preserves each harness's supported controls instead of inventing a shared command language.
- Historical usage rows remain readable, but new voice usage is recorded under realtime capability.

## 4. Open Work

The realtime host and background worker feature is mostly complete.

| Task | Status | Notes |
|---|---|---|
| T15.F env, docs, and audit cleanup | In progress | Remove stale env/docs references and keep an audit script green |
| T17 realtime desktop task UI | Todo | Build the final task-oriented voice console surface |
| T18 replay evals in CI | Todo | Latency, barge-in, false-interrupt, cost, and dispatch accuracy fixtures |
| T19 remove retired turn-detector source | Done | Owner waived the wait for this local-only revamp; the retired detector code and model surfaces are removed |
| T20 live voice fixture and hardware QA | Gated | Requires credentials and real device verification |

## 5. Verification Gates

Run the narrowest relevant gates while iterating, then the broad gates before marking work done.

Core:

```bash
npm --prefix packages/core run typecheck
npm --prefix packages/core run lint
npm --prefix packages/core test
npm --prefix packages/core run protocol:check
```

Desktop UI:

```bash
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run design:check
npm --prefix apps/desktop test
npm --prefix apps/desktop run build
```

Desktop Rust:

```bash
PATH="$HOME/.cargo/bin:$PATH" cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
PATH="$HOME/.cargo/bin:$PATH" cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
PATH="$HOME/.cargo/bin:$PATH" cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings
PATH="$HOME/.cargo/bin:$PATH" cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Engine:

```bash
PATH="$HOME/.cargo/bin:$PATH" cargo fmt --manifest-path packages/engine/Cargo.toml -- --check
PATH="$HOME/.cargo/bin:$PATH" cargo clippy --manifest-path packages/engine/Cargo.toml --all-targets -- -D warnings
PATH="$HOME/.cargo/bin:$PATH" cargo test --manifest-path packages/engine/Cargo.toml
```

API:

```bash
cd services/api
go vet ./...
go test ./...
```

Repository audit:

```bash
node scripts/check-no-cascaded-voice.mjs
git diff --check
```

## 6. Human Verification

Some checks require a real Mac, microphone, speakers, credentials, and human judgement.

1. Verify echo cancellation on open speakers while interrupting a long answer.
2. Verify barge-in reaches silence within the target latency and keeps the first syllables of the new request.
3. Verify hands-free endpointing on natural hesitations.
4. Verify coughs, keyboard noise, and nearby conversation do not create false interrupts.
5. Verify permission prompts open, resolve, and recover cleanly in the desktop UI.
6. Verify text fallback works when realtime voice credentials or audio devices are unavailable.
