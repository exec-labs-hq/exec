# Local Memory Engine Subsystem (`execm`)

Local instructions for agents working within `packages/memory/`.

## Architecture & Responsibilities

- `packages/memory/` contains `execm`, the native Rust local-memory engine:
  - Write-Ahead Log (WAL) and local embedded storage.
  - Semantic and keyword indexing over conversation history.
  - Bounded cancellation state machine (`Control::Cancel`).
  - Optional encryption at rest for local persistent records.

## Directory Hierarchy & Folder Map

```text
packages/memory/
├── execm/
│   ├── src/
│   │   ├── main.rs           # Process entry point
│   │   ├── daemon.rs         # Stdio worker loop & signal handling
│   │   ├── service.rs        # Request routing & bounded execution
│   │   ├── store.rs          # Write-Ahead Log (WAL) & embedded storage
│   │   ├── vector.rs         # Vector embeddings & cosine similarity
│   │   ├── index.rs          # Inverted lexical/keyword index
│   │   ├── code_index.rs     # Code symbol & abstract syntax index
│   │   ├── graph.rs          # Entity relations and memory graph
│   │   ├── cancel.rs         # Bounded cooperative cancellation state machine
│   │   ├── vault.rs          # Local encryption-at-rest keys and storage
│   │   └── extraction.rs     # Text/code entity extraction pipeline
│   └── tests/                # Rust unit & protocol smoke tests (protocol_smoke.rs)
└── Cargo.toml                # Crate manifest
```

## Where to Create New Files

1. **New Indexing Strategy or Retrieval Model:**
   - Place in `execm/src/<strategy>.rs`. Keep **< 250 lines**.
2. **New Cancellation or Lifecycle Guard:**
   - Extend or place in `execm/src/cancel.rs`.
3. **Integration / Smoke Test:**
   - Place in `execm/tests/<test_name>.rs`.

## Cooperative Cancellation & Bounded Queues

- The memory daemon must never be terminated by raw `SIGKILL` without opportunity for WAL checkpointing.
- Out-of-band `Control::Cancel` frames bypass the work queue (`WORK_QUEUE_CAPACITY = 64`).
- Maintain the state machine: in-flight cancellation vs. queued cancellation.
- See [`docs/architecture/reliability.md`](../../docs/architecture/reliability.md) (Finding F2).

## Modularity & File Size

- Strictly adhere to [`docs/architecture/modularity.md`](../../docs/architecture/modularity.md).
- Target file length is **< 300 lines**.

## Local Verification Gates

```bash
cd packages/memory && cargo fmt --check
cd packages/memory && cargo test
cd packages/memory && cargo clippy -- -D warnings
```
