# Local Memory Engine Subsystem (`execm`)

@AGENTS.md

## Claude Code Quick Verification

When working on the local memory daemon:

```bash
cd packages/memory && cargo fmt --check
cd packages/memory && cargo test
cd packages/memory && cargo clippy -- -D warnings
```

## Folder Routing & File Creation Guide

- **New Indexer / Retrieval Strategy:** `execm/src/<name>.rs` (<250L).
- **Cancellation State Machine:** `execm/src/cancel.rs`.
- **Unit & Protocol Smoke Tests:** `execm/tests/<name>.rs`.

## Key Rules for Claude Code
- Cooperative cancellation: Send `Control::Cancel` frame and await grace period before any SIGKILL escalation.
- Bound work queue capacity (`WORK_QUEUE_CAPACITY = 64`).
- Support encryption at rest for local memory partitions.
