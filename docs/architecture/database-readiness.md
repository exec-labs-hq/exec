# Database production readiness

This pass reconstructs the schemas from the repository at PostgreSQL migration 36 and desktop SQLite migration 83. It checks SQLite with memory search projection both absent and present, and covers the browser profile databases separately. The PostgreSQL catalog came from a disposable PostgreSQL 16 server after running the embedded Goose chain. The audit covers application SQL, migrations, data repair scripts, contract types, and documented operational consumers. Production data and out-of-repository queries were outside this review.

## What the schemas serve

| Store | Persisted responsibilities | What protects existing data |
| --- | --- | --- |
| PostgreSQL | Clerk account mirror and webhook deduplication, app activity and first-use metrics, inference requests and usage meters, paid-call idempotency and media blobs, orchestration settings and skills, custom and built-in worker routes, SSH runner enrollment and challenge state | User-scoped queries, foreign keys and checks, transactional webhook processing, provider idempotency, lease and challenge expiration, and the Goose ledger |
| Desktop `exec.db` domain | Account, repository, workspace context, threads, conversation ledger and its full-text index, artifacts and ingestion, harness and model settings, usage and cloud collection outboxes, plans and Loops, runs and worker orchestration, notifications, leases, and MCP authorization | Schema preflight, transactional migrations, foreign-key validation, replay keys, content hashes with runtime consumers, and startup validation |
| Desktop `exec.db` memory | Source cursors and coverage, trajectories and events, search indexes, queue leases and checkpoints, feedback and evidence, project mapping, curation judgments and budgets, audit events and write receipts | Separate checksummed migration ledger, initialization transaction, and explicit rollout for the trajectory search projection |
| Browser SQLite | Profile registry, active profile, and Chrome sync watermarks. Each profile has a file for history, site icons, saved-login metadata, and the legacy import identity used to establish the first profile | Isolated profile files, unique login keys, transactional upgrades, and stable login IDs that reference secrets in Keychain |

The effective schemas already exclude the retired PostgreSQL organizations, cloud Loops, goals and plans. The production baselines exclude those retired schemas. The previous development migration history is retained in Git. SQLite FTS shadow tables, hidden ranking columns, and migration ledger columns are engine-managed.

## Removed storage

| Store | Removed | Evidence |
| --- | --- | --- |
| PostgreSQL | `runner_enrollments.bootstrap_challenge_sha256` | The API only wrote the digest. Claims and renewals verify the signed, purpose-bound challenge against `runner_challenges` and the stored public key. The enrollment request still accepts and validates the same fields. |
| PostgreSQL | `clerk_webhook_deliveries.processed_at` | Both timestamps used `now()` in the same transaction. The deduplication claim and dispatch commit together. `received_at` preserves the event time and `svix_id` preserves deduplication. |
| Desktop | `orchestration_queued_requests.spec_sha256`, `orchestration_queued_requests.role_snapshot_sha256`, `orchestration_workers.nudged_at_ms` | The queue spec hash and worker timestamp had no runtime consumers. The queue snapshot hash had one writer and no reader. The frozen snapshot, request replay key, and independently used agent-start hash remain stored. |
| Memory | `memory_feedback.context_fingerprint`, `judge_usage.search_calls`, `sync_queue.payload_ref`, and the unreferenced `ingest_gaps` table | Nothing used the feedback fingerprint or gap table. The current runtime only wrote zero to the search counter and never read it. The queue payload reference had no writer and was decoded into an unused field. Judgment call counts, feedback, and authoritative job data retain their existing paths. |
| Browser | `logins.created_ms` and `imported_profile.browser` | Login reads and sort order use `last_used_ms`. Legacy adoption reads name, email, picture, and import time. Migration preserves those values and each login ID used to find the secret in Keychain. |

## Storage with active contracts

- The inference ledger keeps the provider report, cost states, and reservations for billing audit and concurrent admission. The paid media store keeps byte-length and hash constraints. The public usage API still accepts the thread filter and thread grouping, and supports historical rows that carry a thread ID.
- Postgres activity, webhook event type, account profile fields, and enrollment revocations carry operational or audit value. The repository documents outside database reads for activity reporting.
- SQLite keeps transcript ordering, replay and revision data, archived ownership, request receipts, queue fencing, and durable outbox state. The transcript policy-version default has no current runtime reader. Dropping it would rewrite the entire hot transcript table for a small gain. Local usage status and provenance fields likewise need an upgrade benchmark and a retention decision before changing a growing outbox table.
- Both trajectory indexes have a role during the existing opt-in search rollout. The projection's switch still controls its initialization and backfill. The separately gated cutover can reclaim the standalone index once a fleet has proven projection parity.

## Generate and apply the production baselines

Run these generator commands from the repository root. PostgreSQL replays the
pre-release schema in a disposable cluster before exporting it. SQLite creates
disposable files through the same store initialization code the application uses.
Both export schema and required setup from those isolated sources.

```sh
make db-generate-postgres-baseline
make db-generate-sqlite-baseline
```

- Fresh Docker PostgreSQL starts with `make infra` and `make migrate`.
- Fresh desktop `exec.db` starts with the current app or `make db-migrate-sqlite`.
  The desktop and memory stores each have a version-1 receipt in the shared file.
- Browser databases use their own version-1 baselines. The browser adopts known
  earlier files in place and preserves the saved login IDs used by Keychain.
- Keep a backup before resetting development databases. The production runners
  require a fresh database when the old development PostgreSQL or `exec.db` history
  is present. Restore those backups with the pre-release build.
- Once the baseline ships, append the next migration for schema changes.
- The installed OSS API saves a private PostgreSQL dump under
  `postgres/pre-migration` before advancing an existing schema. A failed
  backup blocks the upgrade. An app with an older migration set refuses to
  open a newer database.
- Logical restore uses the bundled PostgreSQL client in a single transaction.
  Exec keeps a private pending marker until restore succeeds so retries can
  rebuild the candidate from the unchanged backup.

## Capacity

The following growth paths still need measured limits and an ownership policy:

- **Billing history and webhook delivery IDs.** Define an audit retention period and a replay horizon before pruning. A replay older than the retained deduplication key could otherwise apply a mutation twice.
- **Runner enrollment history.** Challenge pruning already runs in bounded batches. Enrollment history grows across supersessions, and the next-generation query inspects prior rows. Review query plans against representative history and preserve generation monotonicity before adding retention or changing indexes.
- **Postgres connections.** Raw SQL and GORM share one pool per API process. Set a per-process connection budget from the maximum replica count, reserving capacity for migrations and operational access.
- **Local usage and search.** Synced usage events remain on disk until a related chat is deleted. Any retention policy must preserve unsettled work and the idempotency window. Measure trajectory projection activation and cutover separately using real search corpora.
- **Judgment cache.** Startup removes one batch of up to 1,000 expired judgments. The query orders by an unindexed creation timestamp. A long-lived process can build a backlog. Measure the time range query and evaluate indexed, bounded maintenance while preserving paid-result replay.

These changes reduce stored fields and write work. Throughput, storage budgets, migration latency, and recovery time still need measurement with production-shaped workloads.
