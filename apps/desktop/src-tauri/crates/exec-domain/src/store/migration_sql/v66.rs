//! V66: the Swarm ledger, written once.
//!
//! Nothing from the earlier orchestration design survives: its rows are
//! deleted, its mailbox, report, question, and reply-cache tables are dropped,
//! and the one `orchestration_messages` ledger replaces them. Delegation never
//! shipped, so there is no data to move and no coexistence period.
//!
//! The migration suspends foreign keys, so every dependent table is cleared
//! explicitly, children first, and the runner proves the result with a
//! foreign-key check before it commits.

pub(in crate::store) const SQL: &str = r#"
-- 0. Clean slate: children before parents.
DELETE FROM orchestration_terminal_runtime_events;
DELETE FROM orchestration_worker_delivery_outcomes;
DELETE FROM orchestration_worker_reports;
DELETE FROM orchestration_worker_questions;
DELETE FROM orchestration_mailbox;
DELETE FROM orchestration_processed_requests;
DELETE FROM orchestration_parent_worker_wakes;
DELETE FROM orchestration_worker_observations;
DELETE FROM orchestration_stop_operation_targets;
DELETE FROM orchestration_stop_operations;
DELETE FROM orchestration_delegation_receipts;
DELETE FROM orchestration_idempotency;
DELETE FROM orchestration_queued_requests;
DELETE FROM orchestration_worker_attempts;
DELETE FROM worktree_write_leases;
DELETE FROM worktree_write_lease_fences;
DELETE FROM orchestration_workers;
DELETE FROM mcp_conversation_capabilities WHERE run_id IS NOT NULL;

-- 1. Addressing, isolation, and the RSI child worktree.
ALTER TABLE runs ADD COLUMN message_seq INTEGER NOT NULL DEFAULT 0
  CHECK(message_seq >= 0);
ALTER TABLE runs ADD COLUMN item_budget INTEGER NOT NULL DEFAULT 100
  CHECK(item_budget BETWEEN 1 AND 10000);

-- A path is `/root` plus at most four `/<name>` segments of 1 to 32 characters.
ALTER TABLE orchestration_workers ADD COLUMN name TEXT
  CHECK(name IS NULL OR length(name) BETWEEN 1 AND 32);
ALTER TABLE orchestration_workers ADD COLUMN path TEXT
  CHECK(path IS NULL OR length(path) BETWEEN 5 AND 137);
ALTER TABLE orchestration_workers ADD COLUMN max_active INTEGER
  CHECK(max_active IS NULL OR max_active BETWEEN 1 AND 16);
ALTER TABLE orchestration_workers ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0
  CHECK(retry_count BETWEEN 0 AND 2);
ALTER TABLE orchestration_workers ADD COLUMN isolation TEXT NOT NULL DEFAULT 'shared'
  CHECK(isolation IN ('shared','worktree'));
ALTER TABLE orchestration_workers ADD COLUMN child_worktree_id TEXT
  CHECK(child_worktree_id IS NULL OR length(child_worktree_id) BETWEEN 3 AND 128);
ALTER TABLE orchestration_workers ADD COLUMN child_worktree_path TEXT
  CHECK(child_worktree_path IS NULL OR length(child_worktree_path) BETWEEN 1 AND 1024);
ALTER TABLE orchestration_workers ADD COLUMN port_offset INTEGER
  CHECK(port_offset IS NULL OR port_offset IN (10,20,30,40));
ALTER TABLE orchestration_workers ADD COLUMN base_commit_sha TEXT
  CHECK(base_commit_sha IS NULL OR length(base_commit_sha) = 40);
ALTER TABLE orchestration_workers ADD COLUMN result_commit_sha TEXT
  CHECK(result_commit_sha IS NULL OR length(result_commit_sha) = 40);
-- The commit of the seeded state. The winner's changes are the diff from here to
-- its result, because the child is seeded with the parent's uncommitted edits.
ALTER TABLE orchestration_workers ADD COLUMN seed_commit_sha TEXT
  CHECK(seed_commit_sha IS NULL OR length(seed_commit_sha) = 40);
ALTER TABLE orchestration_workers ADD COLUMN promoted_at_ms INTEGER;
ALTER TABLE orchestration_workers ADD COLUMN worktree_cleaned_at_ms INTEGER;

-- No row survives step 0, so there is nothing to backfill: every later worker
-- is inserted with its path.
CREATE UNIQUE INDEX orchestration_workers_path_idx ON orchestration_workers(run_id, path);
CREATE INDEX orchestration_workers_parent_state_idx
  ON orchestration_workers(parent_worker_id, state);
CREATE INDEX orchestration_workers_worktree_idx
  ON orchestration_workers(run_id, isolation, worktree_cleaned_at_ms)
  WHERE isolation = 'worktree';

-- 2. The dispatcher queue and the frozen role.
ALTER TABLE orchestration_queued_requests ADD COLUMN name TEXT
  CHECK(name IS NULL OR length(name) BETWEEN 1 AND 32);
ALTER TABLE orchestration_queued_requests ADD COLUMN isolation TEXT NOT NULL DEFAULT 'shared'
  CHECK(isolation IN ('shared','worktree'));
ALTER TABLE orchestration_queued_requests ADD COLUMN base_commit_sha TEXT
  CHECK(base_commit_sha IS NULL OR length(base_commit_sha) = 40);
ALTER TABLE orchestration_queued_requests ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]'
  CHECK(length(depends_on_json) <= 4096);
ALTER TABLE orchestration_queued_requests ADD COLUMN spec_sha256 TEXT
  CHECK(spec_sha256 IS NULL OR length(spec_sha256) = 64);
ALTER TABLE orchestration_queued_requests ADD COLUMN role_source TEXT NOT NULL DEFAULT 'builtin'
  CHECK(role_source IN ('builtin','settings','adhoc'));
ALTER TABLE orchestration_queued_requests ADD COLUMN role_snapshot_json TEXT NOT NULL DEFAULT '{}'
  CHECK(length(role_snapshot_json) <= 49152);
ALTER TABLE orchestration_queued_requests ADD COLUMN role_snapshot_sha256 TEXT
  CHECK(role_snapshot_sha256 IS NULL OR length(role_snapshot_sha256) = 64);
ALTER TABLE orchestration_queued_requests ADD COLUMN item_key TEXT
  CHECK(item_key IS NULL OR length(item_key) = 64);
ALTER TABLE orchestration_queued_requests ADD COLUMN request_sha256 TEXT
  CHECK(request_sha256 IS NULL OR length(request_sha256) = 64);

ALTER TABLE orchestration_workers ADD COLUMN role_source TEXT NOT NULL DEFAULT 'builtin'
  CHECK(role_source IN ('builtin','settings','adhoc'));
ALTER TABLE orchestration_workers ADD COLUMN role_snapshot_json TEXT NOT NULL DEFAULT '{}'
  CHECK(length(role_snapshot_json) <= 49152);
ALTER TABLE orchestration_workers ADD COLUMN saved_role_id TEXT
  CHECK(saved_role_id IS NULL OR length(saved_role_id) BETWEEN 1 AND 128);
ALTER TABLE orchestration_workers ADD COLUMN save_role_request_id TEXT
  CHECK(save_role_request_id IS NULL OR length(save_role_request_id) BETWEEN 8 AND 64);
ALTER TABLE orchestration_workers ADD COLUMN item_key TEXT
  CHECK(item_key IS NULL OR length(item_key) = 64);
ALTER TABLE orchestration_workers ADD COLUMN request_sha256 TEXT
  CHECK(request_sha256 IS NULL OR length(request_sha256) = 64);
CREATE UNIQUE INDEX orchestration_workers_item_key_idx
  ON orchestration_workers(parent_worker_id, item_key) WHERE item_key IS NOT NULL;

-- A turn is not a result: the phase of a live worker's turn, and the gate that
-- closes one parent's admission without closing a sibling's.
ALTER TABLE orchestration_workers ADD COLUMN turn_phase TEXT NOT NULL DEFAULT 'running'
  CHECK(turn_phase IN ('running','waiting','idle','settling'));
ALTER TABLE orchestration_workers ADD COLUMN idle_reason TEXT
  CHECK(idle_reason IS NULL OR idle_reason IN ('ended','interrupted'));
ALTER TABLE orchestration_workers ADD COLUMN nudged_at_ms INTEGER;
ALTER TABLE orchestration_workers ADD COLUMN children_closed_at_ms INTEGER;
ALTER TABLE orchestration_workers ADD COLUMN failure_seen_at_ms INTEGER;
ALTER TABLE orchestration_workers ADD COLUMN dependency_inputs_json TEXT NOT NULL DEFAULT '[]'
  CHECK(length(dependency_inputs_json) <= 12288);
ALTER TABLE orchestration_workers ADD COLUMN dependency_inputs_sha256 TEXT
  CHECK(dependency_inputs_sha256 IS NULL OR length(dependency_inputs_sha256) = 64);

-- The sidebar error icon: a failure a person has not seen yet.
ALTER TABLE conversations ADD COLUMN failed_at_ms INTEGER;
ALTER TABLE conversations ADD COLUMN failure_seen_at_ms INTEGER;

-- 3. Which orchestration tools a session may use, decided once at admission.
-- A finished worker keeps `readback` until `readback_until_ms`, so a repeat of
-- its own result still finds its receipt.
ALTER TABLE mcp_conversation_capabilities ADD COLUMN orchestration TEXT NOT NULL DEFAULT 'none'
  CHECK(orchestration IN ('none','member','delegate','readback'));
ALTER TABLE mcp_conversation_capabilities ADD COLUMN readback_until_ms INTEGER;

-- 4. Messages. Strict hub and spoke: a relation is never 'sibling'.
CREATE TABLE orchestration_messages(
  message_id       TEXT PRIMARY KEY CHECK(length(message_id) BETWEEN 3 AND 64),
  run_id           TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  run_seq          INTEGER NOT NULL CHECK(run_seq >= 1),
  from_kind        TEXT NOT NULL CHECK(from_kind IN ('agent','user','system')),
  from_worker_id   TEXT REFERENCES orchestration_workers(id) ON DELETE SET NULL,
  from_generation  INTEGER,
  from_path        TEXT NOT NULL,
  to_worker_id     TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  to_path          TEXT NOT NULL,
  relation         TEXT NOT NULL CHECK(relation IN ('parent','child','user','system')),
  kind             TEXT NOT NULL CHECK(kind IN ('status','question','answer','hint','directive','result')),
  authority        TEXT NOT NULL CHECK(authority IN ('directive','advisory')),
  re_message_id    TEXT REFERENCES orchestration_messages(message_id) ON DELETE SET NULL,
  interrupt        INTEGER NOT NULL DEFAULT 0 CHECK(interrupt IN (0,1)),
  outcome          TEXT CHECK(outcome IS NULL OR outcome IN ('ok','failed')),
  metrics_json     TEXT CHECK(metrics_json IS NULL OR length(metrics_json) <= 4096),
  text             TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
  artifacts_json   TEXT NOT NULL DEFAULT '[]' CHECK(length(artifacts_json) <= 2560),
  idempotency_key  TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 128),
  lane             TEXT CHECK(lane IS NULL OR lane IN ('in_band','steer','wake','pty_input')),
  claim_token      TEXT CHECK(claim_token IS NULL OR length(claim_token) BETWEEN 8 AND 64),
  claimed_at_ms    INTEGER,
  event            TEXT CHECK(event IS NULL OR event IN
                     ('started','interrupted','nudged','finishing','settled','promoted')),
  about_worker_id  TEXT REFERENCES orchestration_workers(id) ON DELETE SET NULL,
  result_source    TEXT CHECK(result_source IS NULL OR result_source IN ('reported','fallback')),
  resolved_at_ms   INTEGER,
  resolution       TEXT CHECK(resolution IS NULL OR resolution IN
                     ('answered','expired','stopped','retried')),
  interrupt_started_at_ms INTEGER,
  delivery_uncertain INTEGER NOT NULL DEFAULT 0 CHECK(delivery_uncertain IN (0,1)),
  created_at_ms    INTEGER NOT NULL,
  delivered_at_ms  INTEGER,
  UNIQUE(run_id, run_seq),
  UNIQUE(run_id, from_path, idempotency_key, to_worker_id),
  CHECK((kind = 'result') = (outcome IS NOT NULL)),
  CHECK(metrics_json IS NULL OR kind = 'result'),
  CHECK(interrupt = 0 OR kind = 'directive'),
  CHECK((claim_token IS NULL) = (claimed_at_ms IS NULL)),
  CHECK((kind = 'result') = (result_source IS NOT NULL)),
  CHECK(event IS NULL OR (kind = 'status' AND from_kind = 'system')),
  CHECK(kind = 'question' OR resolved_at_ms IS NULL),
  CHECK((resolved_at_ms IS NULL) = (resolution IS NULL))
) STRICT;
CREATE INDEX orchestration_messages_to_idx ON orchestration_messages(to_worker_id, run_seq);
CREATE INDEX orchestration_messages_claim_idx ON orchestration_messages(claimed_at_ms)
  WHERE claim_token IS NOT NULL AND delivered_at_ms IS NULL;
CREATE INDEX orchestration_messages_re_idx ON orchestration_messages(re_message_id)
  WHERE re_message_id IS NOT NULL;

CREATE TABLE orchestration_inboxes(
  worker_id        TEXT PRIMARY KEY REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  acked_through    INTEGER NOT NULL DEFAULT 0 CHECK(acked_through >= 0),
  updated_at_ms    INTEGER NOT NULL
) STRICT;

-- 4b. One write lease per worktree. `worktree_key` is the parent thread id for
-- a shared worktree and the child worktree id for an RSI child worktree, so
-- four RSI writers never contend with each other or with the parent.
DROP TABLE worktree_write_leases;
DROP TABLE worktree_write_lease_fences;

CREATE TABLE worktree_write_lease_fences(
  worktree_key     TEXT PRIMARY KEY CHECK(length(worktree_key) BETWEEN 3 AND 128),
  last_fence       INTEGER NOT NULL DEFAULT 0 CHECK(last_fence >= 0),
  updated_at_ms    INTEGER NOT NULL
) STRICT;

CREATE TABLE worktree_write_leases(
  worktree_key     TEXT PRIMARY KEY
                     REFERENCES worktree_write_lease_fences(worktree_key) ON DELETE CASCADE,
  run_id           TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  holder_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  holder_generation INTEGER NOT NULL CHECK(holder_generation >= 1),
  lease_kind       TEXT NOT NULL DEFAULT 'worker' CHECK(lease_kind IN ('worker','parent')),
  fence            INTEGER NOT NULL CHECK(fence >= 1),
  acquired_at_ms   INTEGER NOT NULL,
  renewed_at_ms    INTEGER,
  expires_at_ms    INTEGER CHECK(expires_at_ms IS NULL OR expires_at_ms > acquired_at_ms)
) STRICT;
CREATE INDEX worktree_write_leases_run_idx ON worktree_write_leases(run_id);

-- 5. Drops, children first. A report is a `result` message and a question is a
-- `question` message, so their tables, the outcome table that points at the
-- reports, and the file-channel reply cache have no reader left.
DROP TABLE orchestration_worker_delivery_outcomes;
DROP TABLE orchestration_worker_reports;
DROP TABLE orchestration_worker_questions;
DROP TABLE orchestration_mailbox;
DROP TABLE orchestration_processed_requests;
"#;
