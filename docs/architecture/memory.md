# Local memory storage

- Note files are the authority for saved memory content.
- Personal notes live in `~/exec/memory/personal/`, resolved through visible roots.
- Project notes live in the authenticated session checkout's `.exec/memory/`.
- `MEMORY.md` is generated from valid notes. Readers never use it as an authority.
- Hand edits take effect on the next catalog read, including unchanged revision and mtime.
- Runtime state uses the existing `exec.db`. There is no active `memory.db`.

## Owners and boundaries

| Owner | Responsibility |
|---|---|
| `exec-daemon` | Bind tools to trusted session checkouts, supervise memoryd, forward checked UI writes |
| `exec-memoryd` | Validate notes, publish files, read catalogs, rank results, recover operations, own memory runtime tables |
| `exec-memory-protocol` | Typed socket requests, continuations, read references and outcomes |
| `exec-domain` | Visible roots, built-in guide publication and the existing Exec database migration ledger |
| Memory UI | Retain the displayed read reference and draft, show conflicts, request a fresh read before reconciliation |

## Runtime database

- Exec's `schema_migrations` remains unchanged.
- Memory owns `memory_schema_migrations` and a derived runtime baseline.
- Captured sessions, queues, candidates, evidence, feedback, usage and settings remain SQL runtime data.
- Saved note content has no SQL authority or alias table. `memory_note_search` is a disposable FTS5 search corpus, rebuilt from Markdown.
- Memory migration 2 adds this derived table without changing baseline 1 or Exec's migration ledger.
- Memory migration 3 indexes operation state so recovery and ownership checks skip completed history. Migrations 1 and 2 retain their original checksums.
- `trajectory_fts` remains for captured-session search.
- Connections use WAL, full durability, foreign keys and bounded busy waits.
- File identity is pinned so a renamed or replaced database cannot redirect readers.
- The existing Exec database backup covers SQL state. It does not back up note files.

## Checked mutations and recovery

- A read issues a process-scoped token for one validated directory, note ID, revision and byte digest.
- Existing-note mutations require that reference. A different UI union winner cannot redirect the write.
- Agent calls also require their session's checkout to match the pinned project lane.
- Direct Console creation (`memory_create` / `MemoryOp::CreateMemory`) requires a non-delegated caller, a required `operation_id` for idempotent write receipts, and verified ownership of the target project checkout (observing an unindexed workspace checkout on demand when needed).
- The agent MCP surface is exactly `memory_overview`, `memory_retrieve` and `memory_remember`. Retrieve handles queries and exact reads; no compatibility tool aliases remain.
- Private memory protocol version 13 adds deliberate conflict resolution. Version 12 removed agent-only feedback/outcome operations and paid-search continuations. Console person ratings and captured/imported session outcomes retain their existing owners.
- Missing preconditions return decision-needed. Stale references preserve the draft and file.
- Publication uses supported atomic exchange/exclusive primitives and captures displaced bytes.
- Unsupported publication refuses the operation; it never falls back to an unsafe overwrite.
- A protected spool records intended bytes before publication. SQL stores intent metadata and stages.
- Durable receipts apply approval, usage, evidence and audit effects once.
- Scope moves verify the destination before retiring only the checked source.
- Recovery runs before readiness. Unsafe operations remain blocked with their bytes preserved.
- Unavailable project checkouts quarantine only their own pending operations. Database and runtime configuration failures still stop startup.
- Detail reads rediscover durable conflicts for the displayed note, including all affected copies. Resolution tokens cover every current file digest and require the retained directory identities.
- A separate **Keep current files** action cancels the interrupted intent, preserves its intended, displaced and current bytes, and releases its locks. It applies no pending approval, evidence or usage effects. The original request cannot replay after resolution; a new reconciled edit remains a separate deliberate action.
- Unavailable or unreadable targets cannot be resolved until their checkout and valid files are restored. Preview text is bounded; the checks cover complete bytes.
- Legacy development database cleanup is exact-path, bounded and resumable after ownership and recovery.

## Lifetime, privacy and search

- One owner locks both the private data directory and shared personal notes root.
- Directory handles are revalidated; replacing an owned directory fails closed.
- A parent-held pipe ends the child when the parent dies. Readiness probes identify the spawned owner.
- A listener preserves live sockets and unrelated files; shutdown removes only its own socket inode.
- Personal directories are owner-only `0700`; notes, indexes and recovery material are `0600` from creation.
- Project files remain compatible with ordinary Git review. Runtime artifacts stay ignored.
- Origin identity joins clones and worktrees; repositories without an origin use the common-root path fallback.
- Exact reads and duplicate checks use the complete readable catalog.
- Lexical ranking uses the newest 2000 notes per lane. Console unions select at most 4000 documents overall by update time/path before normalization, then keep the existing 200-candidate cap. Older lexical notes in very large unions may be omitted; exact reads/deduplication retain the full catalog.
- New retrieval paginates the bounded ranked set and invalidates cursors when note digests change.
- Exact selectors still honor scope and status. Retrieval uses SQLite FTS5's built-in BM25 without a model call; zero matches remain empty.
- Before ranked queries, synchronize only the current authorized, filtered note snapshot in `exec.db`. Remove absent rows, update changed byte digests and reuse unchanged rows.
- Synchronization and BM25 queries run in one transaction through the serialized writer. Other checkouts cannot affect corpus statistics, scores or result limits.
- The working corpus is shared, rather than retained for every scope/filter combination. Scope switches replace its contents; every search still scans note bytes for freshness.
- Code identifier expansion and English stemming are shared by documents and queries. Title/label weights are 3, applies-when 2, references/body 1. Existing project, overlap, person-rating and recency scoring remain.
- Normalize fields only when their file digest/scope/format-version changes. Query planning reads document frequencies from the scoped FTS index; unchanged notes require no repeated tokenization.
- Search returns references to the current file snapshot, then freshly verifies selected Markdown files before returning lessons. Exact and recent reads bypass FTS ranking.
- A missing search table is recreated lazily; full reindex drops the derived corpus. Neither operation changes Markdown or runtime state.
- This implementation covers local execution. Host selection, remote VMs and cloud storage are outside its scope.

## Verification

- Memory protocol, daemon, domain and memoryd suites cover contracts, checkout isolation and file/runtime behavior.
- UI regressions cover checked edits, approval, archive/restore and explicit fresh-read recovery.
- Git worktree fixtures verify each branch sees only its own note changes.
- Recovery fixtures cover interrupted publication, scope moves, external edits and once-only effects.
- The implementation evidence and acceptance checklist live in `planning/features/2026-10-08-memory-notes-and-exec-db.md`.
