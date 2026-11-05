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
- Migration 4 gives each chat its own hold: `processing_hold` (`skipped` or `failed`), a stable code, and a time.
A hold lives on the chat, not in the queue, so pruning old queue rows cannot lose a failure or a person's Skip.
Chats already in that state when the migration runs are carried over from their newest attempt, unless the chat was judged afterwards.
- A code of `idempotency_outcome_unknown` additionally protects a chat from running again, because the earlier attempt may have spent credits.
The protection survives Skip.
Only new messages release it, because new messages are a new chat to process.
- Every way a curation attempt can end without a result goes through `curation/terminal.rs`, which records the hold in the same savepoint.
A failure is held only if the chat still matches what the attempt saw, so newer messages stay eligible.
The background scan skips held chats with a plain column test and never hashes messages.
- One function, `processing::derive`, turns stored facts into a chat's state: waiting, processing, needs you, couldn't finish, skipped or done.
A chat nothing has run for is waiting, because the background sweep picks up every chat once it has been quiet for a while, so there is no "not processed" state.
It also says whether Process or Skip would change anything.
It reads no database, and codes the interface has no words for are withheld.
`processing::store` loads the facts for a list of chats in one query, and every screen renders that result.
- `memory_trajectory_get` and `memory_trajectory_list` carry each chat's state.
`memory_chat_processing` answers for up to 100 chats and is what a screen polls, only while a chat on it is waiting or processing.
`memory_trajectory_process` and `memory_trajectory_skip` answer with the chat's new state, and return it unchanged when they would do nothing, so no screen has to guess an outcome.
- The free filter treats a person's own ask to keep something ("remember", "from now on", "always", "never", "next time") as a signal.
Such a chat qualifies with just the ask and an answer, so a short chat is no longer turned away as too small.
An ask the agent already saved with `memory_remember` nets to zero, so it is not queued again.
- The throttle on re-processing (one hour and six new messages) protects paid classifier calls.
A chat the free filter turned away (`scan_points = 0`) never reached one, so new messages earn it another free look once the chat is quiet.
- The background sweep looks at a bounded window of chats, so its query leaves out chats that are judged and unchanged.
Otherwise they would fill the window and older unprocessed chats would never be reached.
- The Processing view lists chats that need attention, are in progress or are waiting, attention first, plus recently finished chats.
A finished chat says something only when it left suggestions or a known result, so "Done" is otherwise the whole message.
- A session file over the import size limit or with a corrupt archive is skipped until it changes, and never stops the files after it from importing.
Import and search-index work is shown separately and for every project, because it belongs to Exec and not to one chat.
Rows and the chat's own page read the same state, so a reload or a return to the screen shows the same status.
- `trajectory_fts` remains for captured-session search.
- Connections use WAL, full durability, foreign keys and bounded busy waits.
- File identity is pinned so a renamed or replaced database cannot redirect readers.
- The existing Exec database backup covers SQL state. It does not back up note files.

## Personal chat intake

- A personal root chat (`purpose = 'personal'`, task thread, no repository, not a worker's child) queues exactly two things into `memory_ingest_outbox`: a `HumanProvided` user message at the moment its turn is accepted, and a succeeded `assistant.message` item built only from complete `assistant.text` blocks.
- Provenance is the stored `content_origin`, never a text prefix. Relayed worker reports, briefs and other `SystemGenerated` messages, worker conversations, tool output, reasoning and references are never queued.
- Rows have no project, key the chat by its conversation id, and use stable ids (`outbox:personal:<role>:<item id>`) with `INSERT OR IGNORE`, so replays and later revisions queue once. The existing forwarder acknowledges only after memoryd commits.
- A failed enqueue is dropped inside the chat transaction and never blocks or rolls back the chat write.
- An assistant answer queues only when its stored row is harness output and its turn was started by a `HumanProvided` message, so a reply to a relayed worker report is not a second experience.
- A replayed requested send, or a repeated succeeded assistant upsert, re-attempts the same stable-id enqueue, so intake that failed once is recovered without a new background engine.
- The legacy v1 outbox path now queues nothing for any conversation in a personal chat's thread (root and hidden workers) and fails closed if that check cannot be read. Project chats keep their existing semantics.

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

## Agent session sources

Each built-in agent keeps its own session files.
The adapters in `exec-agent-sources` read them, and a chat gets a project only when the session names a folder that is a git checkout.

| Agent | Where its sessions live | Where the project comes from |
|---|---|---|
| Claude Code | `~/.claude/projects/<folder>/<id>.jsonl` | `cwd` on each row |
| Codex | `~/.codex/sessions/**/<name>.jsonl`, and `<name>.jsonl.zst` once Codex compresses it | `cwd` in `session_meta` |
| Pi, Prime Agent, Command Code | `~/.pi/agent/sessions`, `~/.prime/agent/sessions`, `~/.commandcode/projects/<folder>` (`<id>.jsonl`, not `<id>.checkpoints.jsonl`) | `cwd` in the `session` row |
| Cursor | `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl` | the folder name, matched to a real folder, because rows carry none |
| Qwen Code | `~/.qwen/projects/<folder>/chats/<id>.jsonl` | `cwd` on each row |
| Kimi Code | `<home>/sessions/<workspace>/<session>/agents/main/wire.jsonl` | `cwd` in the session's `state.json` |
| Grok Build | `~/.grok/sessions/<encoded folder>/<session>/chat_history.jsonl` | `info.cwd` in `summary.json` |
| Copilot | `~/.copilot/session-state/<id>/events.jsonl` | `context` in the `session.start` row |
| Antigravity | `brain/<id>/.system_generated/logs/transcript.jsonl` in each Antigravity root | `workspace_uris` in the root's `conversation_summaries.db` |
| OpenCode | `opencode.db` in its data directory (SQLite) | `session.directory` |
| Hermes | `state.db` (SQLite) | `sessions.cwd` and `sessions.git_repo_root` |

Rules for an adapter:

- Write its tests from records copied in shape from a real session, never from invented rows.
  Most adapters once parsed a made-up format and imported nothing from real files.
- Read JSONL through `jsonl::for_each_json_line` and build events with `session::SessionBuilder`.
  They own resume offsets, oversized and half-written lines, event keys, titles and time bounds.
- Keep only what was said or done: the person's prompts, the agent's replies, tool calls and their results.
  System prompts, injected context, reasoning and an agent's own bookkeeping are not conversation.
- Tool output is stored as a `tool_result` event with the tool's name, never as text under a `tool` role.
  The content level that keeps only what was said drops tool events by kind, so output stored any other way would carry file contents past it.
- Rows an agent or an extension injected are not conversation: Pi's bookkeeping rows, Prime Agent's memory digest, a commit hook's findings.
  Only the session header and real messages are read.
- A file that cannot be read is skipped and the scan goes on, so one bad file never blocks the rest.
- Text stored in a database is cut inside the query, so a multi-megabyte row is never loaded whole.
- A session's project is set when it is first imported and never changed after, so an agent that records its folder late should say so in its tests.

## Verification

- Memory protocol, daemon, domain and memoryd suites cover contracts, checkout isolation and file/runtime behavior.
- UI regressions cover checked edits, approval, archive/restore and explicit fresh-read recovery.
- Git worktree fixtures verify each branch sees only its own note changes.
- Recovery fixtures cover interrupted publication, scope moves, external edits and once-only effects.
- The implementation evidence and acceptance checklist live in `planning/features/2026-10-08-memory-notes-and-exec-db.md`.
