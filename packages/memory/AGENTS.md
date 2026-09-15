# Local Memory Engine Subsystem (`execm`)

Local instructions for agents working within `packages/memory/`.

## Architecture & Responsibilities

- `packages/memory/` contains `execm`, the native Rust local-memory engine:
  - Write-Ahead Log (WAL) and local embedded storage.
  - Semantic and keyword indexing over conversation history.
  - Bounded cancellation state machine (`Control::Cancel`).
  - Optional encryption at rest for local persistent records.

## Cooperative Cancellation & Bounded Queues

- The memory daemon must never be terminated by raw `SIGKILL` without opportunity for WAL checkpointing.
- Out-of-band `Control::Cancel` frames bypass the work queue (`WORK_QUEUE_CAPACITY = 64`).
- Maintain the state machine: in-flight cancellation vs. queued cancellation.
- See `.agent/rules/reliability.md` (Finding F2).

## Modularity & File Size

- Strictly adhere to `.agent/rules/modularity.md`.
- Target file length is **< 300 lines**.

## Local Verification Gates

```bash
cd packages/memory && cargo fmt --check
cd packages/memory && cargo test
cd packages/memory && cargo clippy -- -D warnings
```
