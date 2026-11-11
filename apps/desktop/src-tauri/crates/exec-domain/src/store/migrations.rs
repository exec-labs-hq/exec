//! SQLite schema bootstrap for the local desktop store.
//!
//! Exec is still in local-only development, so its previous experimental
//! migration chain was intentionally discarded. A new database begins with one
//! complete schema that represents only the current product: repositories,
//! worktrees, Harness Host conversations, the canonical ledger, local settings,
//! and voice accounting. There is no compatibility path for the old database.
//!
//! Future shipped schema changes append a new, immutable migration to
//! [`MIGRATIONS`]. Each migration runs in its own transaction. A malformed or
//! newer schema history is rejected rather than guessed at or downgraded.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

const MINIMUM_MIGRATION_SPACE: u64 = 512 * 1024 * 1024;
const MINIMUM_V4_ESTIMATE: u64 = 64 * 1024 * 1024;

/// The clean local-development baseline.
const MIGRATION_V1: &str = r#"
CREATE TABLE users(
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL DEFAULT '',
  given_name TEXT NOT NULL DEFAULT '',
  family_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE repositories(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  remote_url TEXT,
  origin TEXT NOT NULL CHECK(origin IN ('local', 'github', 'scaffold')),
  color TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  path TEXT NOT NULL,
  base_branch TEXT NOT NULL
);
CREATE INDEX repositories_user_idx ON repositories(user_id, deleted_at, updated_at);

CREATE TABLE threads(
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  branch TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK(state IN ('active', 'archiving', 'archived')),
  archive_commit TEXT,
  archived_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'repository'
    CHECK(kind IN ('repository', 'ambient')),
  last_active_conversation_id TEXT REFERENCES conversations(id)
);
CREATE INDEX threads_repository_idx ON threads(repository_id, deleted_at, last_active);
CREATE INDEX threads_active_idx ON threads(user_id, repository_id, state, deleted_at, last_active);

CREATE TABLE conversations(
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  native_session_id TEXT,
  selected_model_id TEXT,
  adapter_version TEXT,
  state TEXT NOT NULL DEFAULT 'creating'
    CHECK(state IN ('creating', 'ready', 'working', 'waiting', 'idle', 'failed', 'closed')),
  last_sequence INTEGER NOT NULL DEFAULT 0,
  entity_version INTEGER NOT NULL DEFAULT 1,
  title_source TEXT NOT NULL DEFAULT 'generated'
    CHECK(title_source IN ('user', 'harness', 'generated')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX conversations_thread_idx ON conversations(thread_id, deleted_at, updated_at);
CREATE INDEX conversations_harness_idx
  ON conversations(thread_id, harness_id, deleted_at, updated_at);

CREATE TABLE conversation_items(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  sequence INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('user', 'harness', 'host')),
  kind TEXT NOT NULL CHECK(kind IN (
    'user_message', 'assistant_message', 'activity', 'approval_request',
    'approval_response', 'question', 'command', 'usage', 'state', 'error',
    'summary', 'artifact_ref'
  )),
  turn_id TEXT REFERENCES conversation_turns(id),
  parent_item_id TEXT REFERENCES conversation_items(id),
  native_event_id TEXT,
  content_origin TEXT NOT NULL CHECK(content_origin IN (
    'human_provided', 'harness_generated', 'repository_derived',
    'external_attachment', 'system_generated'
  )),
  rights_basis TEXT NOT NULL DEFAULT 'unknown',
  ingestion_policy_version TEXT NOT NULL DEFAULT '1',
  text_content TEXT,
  payload_json TEXT,
  content_sha256 TEXT,
  created_at INTEGER NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  entity_version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER,
  UNIQUE(conversation_id, sequence)
);
CREATE INDEX conversation_items_timeline_idx
  ON conversation_items(conversation_id, sequence) WHERE deleted_at IS NULL;
CREATE INDEX conversation_items_user_created_idx
  ON conversation_items(user_id, created_at) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX conversation_items_native_event_idx
  ON conversation_items(conversation_id, native_event_id)
  WHERE native_event_id IS NOT NULL;
CREATE INDEX conversation_items_turn_idx
  ON conversation_items(turn_id) WHERE turn_id IS NOT NULL;

CREATE TABLE conversation_turns(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_item_id TEXT NOT NULL REFERENCES conversation_items(id),
  ordinal INTEGER NOT NULL,
  native_turn_id TEXT,
  harness_id TEXT NOT NULL,
  model_id TEXT,
  adapter_version TEXT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  terminal_state TEXT CHECK(terminal_state IN (
    'completed', 'interrupted', 'failed', 'cancelled'
  )),
  created_at INTEGER NOT NULL,
  entity_version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(conversation_id, ordinal)
);
CREATE UNIQUE INDEX conversation_turns_native_turn_idx
  ON conversation_turns(conversation_id, native_turn_id)
  WHERE native_turn_id IS NOT NULL;

CREATE TABLE artifact_objects(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  sha256 TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK(byte_count >= 0),
  media_type TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN (
    'message_attachment', 'tool_output', 'patch', 'diff', 'snapshot', 'other'
  )),
  storage_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  entity_version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER,
  UNIQUE(user_id, sha256)
);

CREATE TABLE conversation_item_artifacts(
  id TEXT PRIMARY KEY,
  conversation_item_id TEXT NOT NULL REFERENCES conversation_items(id),
  artifact_id TEXT NOT NULL REFERENCES artifact_objects(id),
  relation TEXT NOT NULL CHECK(relation IN (
    'attachment', 'tool_output', 'patch', 'diff', 'snapshot', 'other'
  )),
  created_at INTEGER NOT NULL,
  entity_version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(conversation_item_id, artifact_id, relation)
);
CREATE INDEX conversation_item_artifacts_artifact_idx
  ON conversation_item_artifacts(artifact_id);

CREATE TABLE turn_execution_evidence(
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES conversation_turns(id),
  thread_id TEXT NOT NULL REFERENCES threads(id),
  git_head_before TEXT,
  git_head_after TEXT,
  patch_artifact_id TEXT REFERENCES artifact_objects(id),
  verification_artifact_id TEXT REFERENCES artifact_objects(id),
  verification_kind TEXT,
  verification_status TEXT CHECK(verification_status IN (
    'passed', 'failed', 'not_run', 'unknown'
  )),
  outcome_source TEXT NOT NULL CHECK(outcome_source IN (
    'harness', 'user', 'local_check', 'ci'
  )),
  entity_version INTEGER NOT NULL DEFAULT 1,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX turn_execution_evidence_turn_idx ON turn_execution_evidence(turn_id);

-- One definition of searchable text: user-visible messages that are not
-- tombstoned. The Rust writer maintains the external-content FTS index in the
-- same transaction as its canonical item.
CREATE VIEW conversation_search_source AS
  SELECT rowid AS rowid, text_content AS text_content
  FROM conversation_items
  WHERE deleted_at IS NULL
    AND text_content IS NOT NULL
    AND kind IN ('user_message', 'assistant_message');

CREATE VIRTUAL TABLE conversation_search_fts USING fts5(
  text_content,
  content='conversation_search_source',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TABLE harness_installations(
  user_id TEXT NOT NULL REFERENCES users(id),
  harness_id TEXT NOT NULL,
  executable_path TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, harness_id)
);
CREATE INDEX harness_installations_user_idx
  ON harness_installations(user_id, updated_at DESC);

CREATE TABLE model_profiles(
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  purpose TEXT NOT NULL CHECK(purpose IN ('voice', 'agent')),
  tier TEXT NOT NULL CHECK(tier IN ('fast', 'balanced', 'powerful')),
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX model_profiles_default_idx
  ON model_profiles(user_id, purpose, is_default) WHERE is_default = 1;

CREATE TABLE realtime_sessions(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  voice TEXT NOT NULL,
  predecessor_id TEXT REFERENCES realtime_sessions(id),
  surface TEXT NOT NULL DEFAULT 'console' CHECK(surface IN ('console', 'ambient')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);
CREATE INDEX realtime_sessions_conversation_idx
  ON realtime_sessions(conversation_id, started_at);

CREATE TABLE usage_events(
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  thread_id TEXT,
  realtime_session_id TEXT REFERENCES realtime_sessions(id),
  capability TEXT NOT NULL CHECK(capability IN ('completion', 'stt', 'tts', 'realtime')),
  path TEXT NOT NULL CHECK(path IN ('bifrost', 'direct')),
  provider TEXT NOT NULL,
  model_requested TEXT NOT NULL DEFAULT '',
  model_resolved TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('ok', 'error', 'canceled')),
  cost_source TEXT NOT NULL DEFAULT '' CHECK(cost_source IN ('', 'bifrost', 'local')),
  cost_accuracy TEXT NOT NULL DEFAULT 'unknown'
    CHECK(cost_accuracy IN ('provider_reported', 'contract_calculated', 'estimated', 'unknown')),
  cost_status TEXT NOT NULL DEFAULT 'final'
    CHECK(cost_status IN ('pending', 'final', 'unavailable')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_read_tokens INTEGER NOT NULL DEFAULT 0,
  audio_input_tokens INTEGER NOT NULL DEFAULT 0,
  audio_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  audio_input_ms INTEGER NOT NULL DEFAULT 0,
  audio_output_ms INTEGER NOT NULL DEFAULT 0,
  total_cost_usd TEXT NOT NULL DEFAULT '0',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  synced_at INTEGER
);
CREATE INDEX usage_events_sync_idx ON usage_events(synced_at, created_at);
CREATE INDEX usage_events_session_idx ON usage_events(realtime_session_id, created_at);
"#;

// Repository-scoped, local-first sharing.  This is a new immutable migration:
// V1 stays frozen because existing local databases may already contain durable
// conversation history.
const MIGRATION_V2: &str = r#"
CREATE TABLE collection_installations(
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE repository_data_policies(
  id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK(mode IN ('share_for_improvement')),
  policy_version TEXT NOT NULL,
  effective_at INTEGER NOT NULL,
  disabled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX repository_data_policies_one_active_idx
  ON repository_data_policies(repository_id) WHERE disabled_at IS NULL;
CREATE INDEX repository_data_policies_lookup_idx
  ON repository_data_policies(repository_id, user_id, disabled_at, effective_at DESC);

CREATE TABLE collection_policy_snapshots(
  id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL UNIQUE REFERENCES repository_data_policies(id),
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK(mode IN ('share_for_improvement')),
  policy_version TEXT NOT NULL,
  effective_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  snapshot_sha256 TEXT NOT NULL
);

CREATE TABLE cloud_collection_outbox(
  id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL REFERENCES collection_installations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  policy_snapshot_id TEXT NOT NULL REFERENCES collection_policy_snapshots(id),
  entity_kind TEXT NOT NULL CHECK(entity_kind IN ('conversation_item')),
  entity_id TEXT NOT NULL,
  entity_version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  receipt_id TEXT,
  delivered_at INTEGER,
  UNIQUE(policy_snapshot_id, entity_kind, entity_id, entity_version)
);
CREATE INDEX cloud_collection_outbox_pending_idx
  ON cloud_collection_outbox(delivered_at, next_attempt_at, created_at);
"#;

// Bifrost is gone: the inference gateway was removed and only harness hosts
// remain. SQLite cannot drop a value from a CHECK constraint in place, so this
// migration rebuilds usage_events with `bifrost` removed from the `path` and
// `cost_source` checks. No other table references usage_events, so the rebuild
// is safe with foreign keys enabled.
const MIGRATION_V3: &str = r#"
CREATE TABLE usage_events_rebuilt(
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id),
  thread_id TEXT,
  realtime_session_id TEXT REFERENCES realtime_sessions(id),
  capability TEXT NOT NULL CHECK(capability IN ('completion', 'stt', 'tts', 'realtime')),
  path TEXT NOT NULL CHECK(path IN ('direct')),
  provider TEXT NOT NULL,
  model_requested TEXT NOT NULL DEFAULT '',
  model_resolved TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('ok', 'error', 'canceled')),
  cost_source TEXT NOT NULL DEFAULT '' CHECK(cost_source IN ('', 'local')),
  cost_accuracy TEXT NOT NULL DEFAULT 'unknown'
    CHECK(cost_accuracy IN ('provider_reported', 'contract_calculated', 'estimated', 'unknown')),
  cost_status TEXT NOT NULL DEFAULT 'final'
    CHECK(cost_status IN ('pending', 'final', 'unavailable')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_read_tokens INTEGER NOT NULL DEFAULT 0,
  audio_input_tokens INTEGER NOT NULL DEFAULT 0,
  audio_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  audio_input_ms INTEGER NOT NULL DEFAULT 0,
  audio_output_ms INTEGER NOT NULL DEFAULT 0,
  total_cost_usd TEXT NOT NULL DEFAULT '0',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  synced_at INTEGER
);
INSERT INTO usage_events_rebuilt(
  id, request_id, user_id, thread_id, realtime_session_id, capability, path,
  provider, model_requested, model_resolved, status, cost_source, cost_accuracy,
  cost_status, input_tokens, output_tokens, cached_read_tokens, audio_input_tokens,
  audio_output_tokens, total_tokens, audio_input_ms, audio_output_ms, total_cost_usd,
  created_at, updated_at, synced_at
)
SELECT
  id, request_id, user_id, thread_id, realtime_session_id, capability, path,
  provider, model_requested, model_resolved, status, cost_source, cost_accuracy,
  cost_status, input_tokens, output_tokens, cached_read_tokens, audio_input_tokens,
  audio_output_tokens, total_tokens, audio_input_ms, audio_output_ms, total_cost_usd,
  created_at, updated_at, synced_at
FROM usage_events;
DROP TABLE usage_events;
ALTER TABLE usage_events_rebuilt RENAME TO usage_events;
CREATE INDEX usage_events_sync_idx ON usage_events(synced_at, created_at);
CREATE INDEX usage_events_session_idx ON usage_events(realtime_session_id, created_at);
"#;

// Durable cross-harness transcript state. This migration is intentionally
// additive: every added column has a null or literal constant default, legacy
// rows are not rewritten, and semantic registry strings remain open TEXT.
const MIGRATION_V4: &str = r#"
ALTER TABLE conversations ADD COLUMN binding_generation INTEGER NOT NULL DEFAULT 0
  CHECK(binding_generation >= 0);
ALTER TABLE conversations ADD COLUMN binding_state TEXT NOT NULL DEFAULT 'active'
  CHECK(binding_state IN ('active', 'quarantined'));
ALTER TABLE conversations ADD COLUMN terminal_assistant_contract TEXT NOT NULL DEFAULT 'optional'
  CHECK(terminal_assistant_contract IN ('required', 'optional', 'not_applicable'));
ALTER TABLE conversations ADD COLUMN native_reconciliation TEXT NOT NULL DEFAULT 'none'
  CHECK(native_reconciliation IN ('full', 'snapshot', 'session_file', 'none'));
ALTER TABLE conversations ADD COLUMN transcript_protocol TEXT NOT NULL DEFAULT 'v1'
  CHECK(transcript_protocol IN ('v1', 'v2'));

ALTER TABLE conversation_items ADD COLUMN semantic_type TEXT;
ALTER TABLE conversation_items ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_items ADD COLUMN normalized_status TEXT;
ALTER TABLE conversation_items ADD COLUMN native_status TEXT;
ALTER TABLE conversation_items ADD COLUMN current_payload_sha256 TEXT;
ALTER TABLE conversation_items ADD COLUMN recovered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_items ADD COLUMN post_settlement INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER conversation_items_v2_state_insert
BEFORE INSERT ON conversation_items
WHEN NEW.revision < 0 OR NEW.recovered NOT IN (0, 1) OR NEW.post_settlement NOT IN (0, 1)
BEGIN
  SELECT RAISE(ABORT, 'invalid conversation item current state');
END;

CREATE TRIGGER conversation_items_v2_state_update
BEFORE UPDATE OF revision, recovered, post_settlement ON conversation_items
WHEN NEW.revision < 0 OR NEW.recovered NOT IN (0, 1) OR NEW.post_settlement NOT IN (0, 1)
BEGIN
  SELECT RAISE(ABORT, 'invalid conversation item current state');
END;

CREATE TABLE conversation_item_identities(
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  canonical_key TEXT NOT NULL,
  conversation_item_id TEXT NOT NULL UNIQUE REFERENCES conversation_items(id),
  PRIMARY KEY(conversation_id, canonical_key)
);

CREATE TRIGGER conversation_item_identities_owner_insert
BEFORE INSERT ON conversation_item_identities
WHEN
  (SELECT conversation_id FROM conversation_items WHERE id = NEW.conversation_item_id)
    <> NEW.conversation_id
BEGIN
  SELECT RAISE(ABORT, 'conversation item identity owner mismatch');
END;

CREATE TRIGGER conversation_item_identities_owner_update
BEFORE UPDATE OF conversation_id, conversation_item_id
ON conversation_item_identities
WHEN
  (SELECT conversation_id FROM conversation_items WHERE id = NEW.conversation_item_id)
    <> NEW.conversation_id
BEGIN
  SELECT RAISE(ABORT, 'conversation item identity owner mismatch');
END;
ALTER TABLE conversation_turns ADD COLUMN lifecycle_state TEXT;
ALTER TABLE conversation_turns ADD COLUMN terminal_source_key TEXT;
ALTER TABLE conversation_turns ADD COLUMN terminal_assistant_contract TEXT
  CHECK(terminal_assistant_contract IN ('required', 'optional', 'not_applicable'));
ALTER TABLE conversation_turns ADD COLUMN output_disposition TEXT
  CHECK(output_disposition IN (
    'present', 'recovered', 'partial', 'missing',
    'unverified_empty', 'intentionally_empty'
  ));
ALTER TABLE conversation_turns ADD COLUMN integrity_state TEXT;
ALTER TABLE conversation_turns ADD COLUMN integrity_code TEXT;
ALTER TABLE conversation_turns ADD COLUMN settled_at INTEGER;

CREATE UNIQUE INDEX conversation_turns_terminal_source_idx
  ON conversation_turns(conversation_id, terminal_source_key)
  WHERE terminal_source_key IS NOT NULL;

CREATE TABLE conversation_item_content_blocks(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  conversation_item_id TEXT NOT NULL,
  block_key TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  content_model_version INTEGER NOT NULL CHECK(content_model_version > 0),
  semantic_type TEXT NOT NULL,
  relation TEXT,
  label TEXT,
  media_type TEXT,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  storage_kind TEXT NOT NULL CHECK(storage_kind IN (
    'inline_text', 'inline_json', 'artifact', 'reference'
  )),
  inline_text TEXT,
  inline_json TEXT,
  reference_json TEXT,
  artifact_id TEXT,
  pending_artifact_stream_key TEXT,
  metadata_json TEXT,
  complete INTEGER NOT NULL CHECK(complete IN (0, 1)),
  content_sha256 TEXT,
  byte_count INTEGER CHECK(byte_count IS NULL OR byte_count >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(
    (storage_kind = 'artifact'
      AND inline_text IS NULL AND inline_json IS NULL AND reference_json IS NULL
      AND (artifact_id IS NOT NULL OR (pending_artifact_stream_key IS NOT NULL AND complete = 0)))
    OR (
      storage_kind <> 'artifact' AND pending_artifact_stream_key IS NULL AND
      (inline_text IS NOT NULL) +
      (inline_json IS NOT NULL) +
      (reference_json IS NOT NULL) +
      (artifact_id IS NOT NULL) = 1
    )
  ),
  CHECK(complete = 0 OR content_sha256 IS NOT NULL),
  FOREIGN KEY(conversation_item_id) REFERENCES conversation_items(id),
  FOREIGN KEY(artifact_id) REFERENCES artifact_objects(id),
  UNIQUE(conversation_item_id, block_key),
  UNIQUE(conversation_item_id, ordinal)
);

CREATE INDEX conversation_content_blocks_artifact_idx
  ON conversation_item_content_blocks(artifact_id)
  WHERE artifact_id IS NOT NULL;

CREATE TRIGGER conversation_content_blocks_tenant_insert
BEFORE INSERT ON conversation_item_content_blocks
WHEN
  (SELECT user_id FROM conversation_items WHERE id = NEW.conversation_item_id) <> NEW.user_id
  OR (
    NEW.artifact_id IS NOT NULL
    AND (SELECT user_id FROM artifact_objects WHERE id = NEW.artifact_id) <> NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'content block tenant mismatch');
END;

CREATE TRIGGER conversation_content_blocks_tenant_update
BEFORE UPDATE OF user_id, conversation_item_id, artifact_id
ON conversation_item_content_blocks
WHEN
  (SELECT user_id FROM conversation_items WHERE id = NEW.conversation_item_id) <> NEW.user_id
  OR (
    NEW.artifact_id IS NOT NULL
    AND (SELECT user_id FROM artifact_objects WHERE id = NEW.artifact_id) <> NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'content block tenant mismatch');
END;

CREATE TABLE artifact_ingests(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  turn_id TEXT NOT NULL REFERENCES conversation_turns(id),
  owner_canonical_key TEXT NOT NULL,
  artifact_stream_key TEXT NOT NULL,
  block_key TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  content_model_version INTEGER NOT NULL CHECK(content_model_version > 0),
  semantic_type TEXT NOT NULL,
  label TEXT,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  capability_token_hash TEXT NOT NULL,
  staging_name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  relation TEXT,
  maximum_bytes INTEGER NOT NULL CHECK(maximum_bytes > 0),
  observed_bytes INTEGER NOT NULL DEFAULT 0 CHECK(observed_bytes >= 0),
  status TEXT NOT NULL CHECK(status IN (
    'open', 'finalizing', 'complete', 'partial', 'failed'
  )),
  expires_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(conversation_id, artifact_stream_key),
  UNIQUE(conversation_id, owner_canonical_key, block_key, revision)
);
"#;

// Harness visibility is an explicit local user preference, independent of
// executable overrides and runtime detection. Keeping it in its own table means
// disabling a harness never discards the custom executable path the user chose.
const MIGRATION_V5: &str = r#"
CREATE TABLE harness_enablements(
  user_id TEXT NOT NULL REFERENCES users(id),
  harness_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, harness_id)
);
CREATE INDEX harness_enablements_user_idx
  ON harness_enablements(user_id, enabled, updated_at DESC);
"#;

// Organization ownership on local usage records.
//
// This is the ONLY organization data SQLite may hold. It is not a mirror of the
// cloud organization model: it is ownership metadata on outbox rows that must
// still reach the cloud, so an event can be attributed to the organization that
// was active when the usage actually happened. Organization names, memberships,
// roles, invitations, domains, and settings are cloud state and must never be
// stored locally.
//
// `unsendable_reason` records a terminal local outcome, such as the person
// having been removed from that organization before the event synchronized.
// Such an event is retired with a safe reason rather than retried forever or
// silently re-attributed to whichever organization happens to be active now.
const MIGRATION_V6: &str = r#"
ALTER TABLE usage_events ADD COLUMN organization_id TEXT;
ALTER TABLE usage_events ADD COLUMN unsendable_reason TEXT;
DROP INDEX IF EXISTS usage_events_sync_idx;
CREATE INDEX usage_events_sync_idx
  ON usage_events(synced_at, unsendable_reason, organization_id, created_at);
"#;

// Conversation browsing: a keyset-ordered list projection and a local cache of
// last-known display labels.
//
// The labels table caches catalog text so a saved conversation stays readable
// when its coding agent is offline, signed out, uninstalled, or renamed, and
// the list projection never falls back to an internal identifier in the UI.
//
// It is scoped by user because an adapter's labels are not globally canonical:
// a model alias or an enterprise deployment name observed while one person is
// signed in must never be shown to another account on the same machine.
// `model_id = ''` names the agent itself, so one primary key covers agent and
// model labels without a nullable key column.
const MIGRATION_V7: &str = r#"
CREATE TABLE harness_display_labels(
  user_id TEXT NOT NULL REFERENCES users(id),
  harness_id TEXT NOT NULL,
  model_id TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, harness_id, model_id)
) WITHOUT ROWID;

CREATE INDEX conversations_thread_list_idx
  ON conversations(thread_id, user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;
"#;

// Durable Exec Work scopes reuse threads without pretending that a managed
// non-code directory is a repository. Rebuilding is required because the V1
// repository foreign key is also NOT NULL and the original kind CHECK is
// closed over repository and ambient only.
//
// Existing ambient rows necessarily carry a repository under the V1 shape.
// Their intended ownership cannot be inferred safely, so the guard aborts the
// whole transaction before any table is replaced.
const MIGRATION_V8: &str = r#"
CREATE TABLE work_scope_migration_guard(
  incompatible_rows INTEGER NOT NULL CHECK(incompatible_rows = 0)
);
INSERT INTO work_scope_migration_guard(incompatible_rows)
  SELECT COUNT(*) FROM threads WHERE kind <> 'repository';
DROP TABLE work_scope_migration_guard;

CREATE TABLE threads_rebuilt(
  id TEXT PRIMARY KEY,
  repository_id TEXT REFERENCES repositories(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  branch TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK(state IN ('active', 'archiving', 'archived')),
  archive_commit TEXT,
  archived_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'repository'
    CHECK(kind IN ('repository', 'ambient', 'work_project', 'work_inbox')),
  last_active_conversation_id TEXT REFERENCES conversations(id),
  CHECK(
    (kind = 'repository' AND repository_id IS NOT NULL AND length(branch) > 0)
    OR (
      kind IN ('ambient', 'work_project', 'work_inbox')
      AND repository_id IS NULL
      AND branch = ''
    )
  )
);

INSERT INTO threads_rebuilt(
  id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,
  deleted_at,branch,worktree_path,state,archive_commit,archived_at,kind,
  last_active_conversation_id
)
SELECT
  id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,
  deleted_at,branch,worktree_path,state,archive_commit,archived_at,kind,
  last_active_conversation_id
FROM threads;

DROP TABLE threads;
ALTER TABLE threads_rebuilt RENAME TO threads;

CREATE INDEX threads_repository_idx
  ON threads(repository_id, deleted_at, last_active)
  WHERE kind = 'repository';
CREATE INDEX threads_active_idx
  ON threads(user_id, kind, state, deleted_at, last_active);
CREATE UNIQUE INDEX threads_one_work_inbox_per_user_idx
  ON threads(user_id)
  WHERE kind = 'work_inbox' AND deleted_at IS NULL;

CREATE TABLE work_scope_metadata(
  thread_id TEXT PRIMARY KEY REFERENCES threads(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  context_revision INTEGER NOT NULL DEFAULT 0 CHECK(context_revision >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(length(CAST(instructions AS BLOB)) <= 100000)
);

CREATE TRIGGER work_scope_metadata_owner_insert
BEFORE INSERT ON work_scope_metadata
WHEN NOT EXISTS(
  SELECT 1 FROM threads
  WHERE id = NEW.thread_id
    AND user_id = NEW.user_id
    AND kind IN ('work_project', 'work_inbox')
)
BEGIN
  SELECT RAISE(ABORT, 'work scope metadata owner mismatch');
END;

CREATE TRIGGER work_scope_metadata_owner_update
BEFORE UPDATE OF thread_id, user_id ON work_scope_metadata
WHEN NOT EXISTS(
  SELECT 1 FROM threads
  WHERE id = NEW.thread_id
    AND user_id = NEW.user_id
    AND kind IN ('work_project', 'work_inbox')
)
BEGIN
  SELECT RAISE(ABORT, 'work scope metadata owner mismatch');
END;

CREATE TABLE work_context_items(
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  display_name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK(byte_count >= 0 AND byte_count <= 10485760),
  sha256 TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE(thread_id, relative_path)
);

CREATE INDEX work_context_items_scope_idx
  ON work_context_items(thread_id, deleted_at, created_at);

CREATE TRIGGER work_context_items_owner_insert
BEFORE INSERT ON work_context_items
WHEN NOT EXISTS(
  SELECT 1 FROM threads
  WHERE id = NEW.thread_id
    AND user_id = NEW.user_id
    AND kind = 'work_project'
)
BEGIN
  SELECT RAISE(ABORT, 'work context owner mismatch');
END;

CREATE TRIGGER work_context_items_owner_update
BEFORE UPDATE OF thread_id, user_id ON work_context_items
WHEN NOT EXISTS(
  SELECT 1 FROM threads
  WHERE id = NEW.thread_id
    AND user_id = NEW.user_id
    AND kind = 'work_project'
)
BEGIN
  SELECT RAISE(ABORT, 'work context owner mismatch');
END;
"#;

const MIGRATION_V9: &str = r#"
UPDATE threads SET last_active_conversation_id = NULL
  WHERE last_active_conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM conversation_item_content_blocks
  WHERE conversation_item_id IN (
    SELECT item.id FROM conversation_items AS item
    JOIN conversations AS conversation ON conversation.id = item.conversation_id
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM conversation_item_artifacts
  WHERE conversation_item_id IN (
    SELECT item.id FROM conversation_items AS item
    JOIN conversations AS conversation ON conversation.id = item.conversation_id
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM artifact_ingests
  WHERE conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM conversation_item_identities
  WHERE conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM turn_execution_evidence
  WHERE thread_id IN (SELECT id FROM threads WHERE kind = 'work_project')
     OR turn_id IN (
       SELECT turn.id FROM conversation_turns AS turn
       JOIN conversations AS conversation ON conversation.id = turn.conversation_id
       JOIN threads AS thread ON thread.id = conversation.thread_id
       WHERE thread.kind = 'work_project'
     );

DELETE FROM usage_events
  WHERE realtime_session_id IN (
    SELECT session.id FROM realtime_sessions AS session
    JOIN conversations AS conversation ON conversation.id = session.conversation_id
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM realtime_sessions
  WHERE conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM conversation_items
  WHERE conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('rebuild');

DELETE FROM conversation_turns
  WHERE conversation_id IN (
    SELECT conversation.id FROM conversations AS conversation
    JOIN threads AS thread ON thread.id = conversation.thread_id
    WHERE thread.kind = 'work_project'
  );

DELETE FROM conversations
  WHERE thread_id IN (SELECT id FROM threads WHERE kind = 'work_project');

DROP TABLE work_context_items;
DROP TABLE work_scope_metadata;

CREATE TABLE threads_rebuilt(
  id TEXT PRIMARY KEY,
  repository_id TEXT REFERENCES repositories(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  branch TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK(state IN ('active', 'archiving', 'archived')),
  archive_commit TEXT,
  archived_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'repository'
    CHECK(kind IN ('repository', 'task')),
  last_active_conversation_id TEXT REFERENCES conversations(id),
  CHECK(
    (kind = 'repository' AND repository_id IS NOT NULL AND length(branch) > 0)
    OR (kind = 'task' AND repository_id IS NULL AND branch = '')
  )
);

INSERT INTO threads_rebuilt(
  id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,
  deleted_at,branch,worktree_path,state,archive_commit,archived_at,kind,
  last_active_conversation_id
)
SELECT
  id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,
  deleted_at,branch,worktree_path,state,archive_commit,archived_at,
  CASE WHEN kind = 'work_inbox' THEN 'task' ELSE kind END,
  last_active_conversation_id
FROM threads
WHERE kind IN ('repository', 'work_inbox');

DROP TABLE threads;
ALTER TABLE threads_rebuilt RENAME TO threads;

CREATE INDEX threads_repository_idx
  ON threads(repository_id, deleted_at, last_active)
  WHERE kind = 'repository';
CREATE INDEX threads_active_idx
  ON threads(user_id, kind, state, deleted_at, last_active);
CREATE UNIQUE INDEX threads_one_task_per_user_idx
  ON threads(user_id)
  WHERE kind = 'task' AND deleted_at IS NULL;
"#;

// Device-local execution state only. Cloud plan data remains exclusively in the
// API database; this table remembers which local worktree materializes a plan.
const MIGRATION_V10: &str = r#"
CREATE TABLE plan_worktree_bindings(
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL CHECK(length(plan_id) > 0),
  thread_id TEXT NOT NULL REFERENCES threads(id),
  worktree_path TEXT NOT NULL CHECK(length(worktree_path) > 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, plan_id),
  UNIQUE(user_id, thread_id),
  UNIQUE(user_id, worktree_path)
);
CREATE INDEX plan_worktree_bindings_user_thread_idx
  ON plan_worktree_bindings(user_id, thread_id);
"#;

// An archive is retained local history, not a deletion tombstone. Keeping the
// two markers separate lets normal deletion retention purge only explicit
// deletes while archived standalone Tasks remain recoverable.
const MIGRATION_V11: &str = r#"
ALTER TABLE conversations ADD COLUMN archived_at INTEGER;
CREATE INDEX conversations_active_idx
  ON conversations(thread_id, archived_at, deleted_at, updated_at);
"#;

// A plan execution scope is private device-local process state. It deliberately
// does not reference threads or conversations: planning may need repository
// context, but it must not create an implementation workspace as a side effect.
const MIGRATION_V12: &str = r#"
CREATE TABLE plan_execution_scopes(
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL CHECK(length(plan_id) > 0),
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  scope_id TEXT NOT NULL CHECK(length(scope_id) > 0),
  worktree_path TEXT NOT NULL CHECK(length(worktree_path) > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, plan_id),
  UNIQUE(user_id, scope_id),
  UNIQUE(user_id, worktree_path)
);
CREATE INDEX plan_execution_scopes_repository_idx
  ON plan_execution_scopes(user_id, repository_id, updated_at);
"#;

// A visible implementation workspace is distinct from the private plan
// execution scope. Its association survives a failed session admission so a
// retry resumes the same worktree instead of creating another checkout.
const MIGRATION_V13: &str = r#"
CREATE TABLE plan_implementation_worktrees(
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL CHECK(length(plan_id) > 0),
  thread_id TEXT NOT NULL REFERENCES threads(id),
  worktree_path TEXT NOT NULL CHECK(length(worktree_path) > 0),
  confirmed_plan_revision_id TEXT NOT NULL CHECK(length(confirmed_plan_revision_id) > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, plan_id),
  UNIQUE(user_id, thread_id),
  UNIQUE(user_id, worktree_path)
);
CREATE INDEX plan_implementation_worktrees_thread_idx
  ON plan_implementation_worktrees(user_id, thread_id);
"#;

// The review coordinator's recovery journal.
//
// These two tables are deliberately NOT a second copy of review state. The
// plans service owns plan batches, runs, and comments; this records only what
// native needs to finish or clean up work its own process started, and it holds
// no prompt, source path, patch, raw output, transcript, or comment body.
//
// The distinction matters after a crash. A durable batch in the service with no
// journal row is simply a batch nobody is driving; a journal row with no
// durable batch is work that must be settled or erased. Reconciliation reads
// exactly these rows once per process epoch and then acts on disk truth.
const MIGRATION_V14: &str = r#"
CREATE TABLE review_batch_operations(
  operation_id TEXT PRIMARY KEY,
  requested_batch_id TEXT NOT NULL CHECK(length(requested_batch_id) > 0),
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK(scope IN ('plan', 'workspace')),
  scope_id TEXT NOT NULL CHECK(length(scope_id) > 0),
  request_hash TEXT NOT NULL CHECK(length(request_hash) > 0),
  phase TEXT NOT NULL CHECK(phase IN ('requested', 'preparing', 'admitted', 'failed')),
  reason_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  -- A terminal admission carries its completion time and a live one does not,
  -- so a resumed process can tell "still preparing" from "already answered".
  CHECK((phase IN ('admitted', 'failed')) = (completed_at IS NOT NULL)),
  -- Only a refusal explains itself.
  CHECK((reason_code IS NOT NULL) <= (phase = 'failed'))
);
CREATE INDEX review_batch_operations_user_idx
  ON review_batch_operations(user_id, phase, created_at);
CREATE INDEX review_batch_operations_batch_idx
  ON review_batch_operations(requested_batch_id);

CREATE TABLE review_run_operations(
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL CHECK(length(batch_id) > 0),
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK(scope IN ('plan', 'workspace')),
  scope_id TEXT NOT NULL CHECK(length(scope_id) > 0),
  reviewer_order INTEGER NOT NULL CHECK(reviewer_order BETWEEN 0 AND 2),
  -- Relative to the run's own review root, never an absolute path, so a moved
  -- application data directory cannot strand a cleanup.
  output_path_relative TEXT NOT NULL CHECK(length(output_path_relative) > 0),
  -- The process that owns this run. Nothing from an earlier epoch is live, so
  -- this is the whole liveness test after a restart.
  process_epoch TEXT NOT NULL CHECK(length(process_epoch) > 0),
  -- Set while a validated terminal result exists that the owning domain has not
  -- accepted yet. It is what keeps a settled review from being lost to a
  -- temporary network or authentication failure.
  terminal_delivery_pending INTEGER NOT NULL DEFAULT 0 CHECK(terminal_delivery_pending IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX review_run_operations_batch_idx ON review_run_operations(batch_id);
CREATE INDEX review_run_operations_epoch_idx ON review_run_operations(user_id, process_epoch);
"#;

// Workspace review results, which are local-only by design.
//
// Plan review lives in the plans service because a plan is a shared artifact
// that teammates read. A workspace review describes uncommitted code on one
// person's machine, so its comments, run metadata, and history stay here and
// never enter cloud storage or diagnostics.
//
// A batch is identified by one Git tree object. There is deliberately no batch
// `state`, `expected_run_count`, or `completed_at` column: those are derived
// from at most three child rows, and a stored copy could disagree with the runs
// it summarizes. Staleness is likewise not stored - it is a comparison between
// `tree_oid` and the tree that is saved right now, and freezing that comparison
// into a column would make a review look current after the code moved.
//
// The worktree is identified by its thread. A thread owns exactly one worktree
// path in this schema, so a separate worktree column would be a second name for
// the same thing and an opportunity for the two to disagree.
const MIGRATION_V15: &str = r#"
CREATE TABLE workspace_review_batches(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  base_commit TEXT NOT NULL CHECK(length(base_commit) > 0),
  head_commit TEXT NOT NULL CHECK(length(head_commit) > 0),
  tree_oid TEXT NOT NULL CHECK(length(tree_oid) > 0),
  changed_file_count INTEGER NOT NULL CHECK(changed_file_count >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX workspace_review_batches_thread_idx
  ON workspace_review_batches(user_id, thread_id, created_at DESC);
CREATE INDEX workspace_review_batches_repository_idx
  ON workspace_review_batches(repository_id);

CREATE TABLE workspace_review_runs(
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES workspace_review_batches(id) ON DELETE CASCADE,
  harness_id TEXT NOT NULL CHECK(length(harness_id) > 0),
  model_id TEXT NOT NULL CHECK(length(model_id) > 0),
  reviewer_order INTEGER NOT NULL CHECK(reviewer_order BETWEEN 0 AND 2),
  comment_limit INTEGER NOT NULL CHECK(comment_limit BETWEEN 1 AND 200),
  state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','stopped')),
  reason_code TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  -- One reviewer pair reviews a batch once, at one stable ordinal, so submitted
  -- order survives a reload and never depends on a completion race.
  UNIQUE(batch_id, reviewer_order),
  UNIQUE(batch_id, harness_id, model_id),
  -- A terminal run has a completion time and a live one does not. Batch
  -- completion is derived from these stamps.
  CHECK((state IN ('succeeded','failed','stopped')) = (completed_at IS NOT NULL)),
  -- Only a refusal explains itself. Stop is the person's own decision and is
  -- not a failure wearing a reason code.
  CHECK((reason_code IS NOT NULL) = (state IN ('failed','stopped')))
);
CREATE INDEX workspace_review_runs_batch_idx ON workspace_review_runs(batch_id, reviewer_order);

-- Comments are immutable in the first release. There is no dismissed or
-- resolved column, because an unused state is one that rots.
CREATE TABLE workspace_review_comments(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workspace_review_runs(id) ON DELETE CASCADE,
  -- NULL path means a repository-level observation with no line anchor.
  path TEXT,
  start_line INTEGER,
  end_line INTEGER,
  severity TEXT NOT NULL CHECK(severity IN ('low','med','high')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4096),
  created_at INTEGER NOT NULL,
  -- A range needs a file to be a range in, and it must be a real forward span.
  CHECK(path IS NOT NULL OR (start_line IS NULL AND end_line IS NULL)),
  CHECK(start_line IS NULL OR start_line >= 1),
  CHECK((start_line IS NULL) = (end_line IS NULL)),
  CHECK(end_line IS NULL OR end_line >= start_line),
  CHECK(path IS NULL OR length(path) BETWEEN 1 AND 1024)
);
CREATE INDEX workspace_review_comments_run_idx ON workspace_review_comments(run_id, severity);
CREATE INDEX workspace_review_comments_path_idx ON workspace_review_comments(run_id, path);
"#;

// What a review run needs in order to be settled by someone other than the task
// that started it, and where workspace source-disclosure consent lives.
//
// Two gaps close here.
//
// A plan run could previously only be settled by the task holding its context.
// Stop on a queued run, and recovery after a restart, both need to reach the
// plans service without that task, so the journal now carries the four bounded
// identifiers a settlement requires: organization, reviewed revision, harness,
// and model. They are identifiers, not content - still no prompt, path, patch,
// output, transcript, or comment body.
//
// Provider consent was renderer state, which means it was advice. A person's
// source is only sent to a provider they approved, so the approval has to be
// something admission can check rather than something a caller asserts.
const MIGRATION_V16: &str = r#"
ALTER TABLE review_run_operations ADD COLUMN organization_id TEXT;
ALTER TABLE review_run_operations ADD COLUMN plan_revision_id TEXT;
ALTER TABLE review_run_operations ADD COLUMN harness_id TEXT;
ALTER TABLE review_run_operations ADD COLUMN model_id TEXT;

CREATE TABLE review_provider_consent(
  user_id TEXT NOT NULL REFERENCES users(id),
  harness_id TEXT NOT NULL CHECK(length(harness_id) > 0),
  -- Raising the product's consent version invalidates every earlier approval,
  -- so a past consent can never silently cover a wider disclosure.
  consent_version INTEGER NOT NULL CHECK(consent_version > 0),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, harness_id)
);
"#;

// A plan request crosses the SQLite and service transaction boundaries. The
// local record therefore distinguishes a submitted request from a service run
// that has been confirmed, so restart recovery can replay only the exact
// idempotent request rather than inventing a compatibility run. Workspace
// capture has the opposite ordering problem: its cleanup obligation exists
// before the Git pin or export, and remains until both have been verified gone.
const MIGRATION_V17: &str = r#"
ALTER TABLE review_run_operations ADD COLUMN remote_admission_started INTEGER NOT NULL DEFAULT 1
  CHECK(remote_admission_started IN (0, 1));
ALTER TABLE review_run_operations ADD COLUMN domain_admitted INTEGER NOT NULL DEFAULT 1
  CHECK(domain_admitted IN (0, 1));
ALTER TABLE review_run_operations ADD COLUMN stop_requested INTEGER NOT NULL DEFAULT 0
  CHECK(stop_requested IN (0, 1));
CREATE INDEX review_run_operations_unconfirmed_plan_idx
  ON review_run_operations(user_id, scope, domain_admitted, remote_admission_started, created_at);
-- A batch id is the service idempotency key and the recovery-journal grouping
-- key. Reusing it for another admission would make a restart join unrelated
-- reviewers, so reject the collision before either request can leave native.
CREATE UNIQUE INDEX review_batch_operations_requested_batch_unique
  ON review_batch_operations(requested_batch_id);

CREATE TABLE workspace_review_cleanup_operations(
  batch_id TEXT PRIMARY KEY CHECK(length(batch_id) > 0),
  user_id TEXT NOT NULL REFERENCES users(id),
  -- Cleanup must finish before a worktree may disappear. A cascading row would
  -- erase the only proof that its pin still needs removal.
  thread_id TEXT NOT NULL REFERENCES threads(id),
  tree_oid TEXT,
  process_epoch TEXT NOT NULL CHECK(length(process_epoch) > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX workspace_review_cleanup_operations_epoch_idx
  ON workspace_review_cleanup_operations(user_id, process_epoch, created_at);
"#;

// Mutable plan text is application data. Keeping it in SQLite lets planning
// begin without creating a checkout or writing into the person's repository.
// The renamed legacy table exists only as bounded relocation input and is
// deleted by the startup reconciler after its drafts and directories settle.
const MIGRATION_V18: &str = r#"
CREATE TABLE plan_drafts(
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL CHECK(length(plan_id) > 0),
  kind TEXT NOT NULL DEFAULT 'plan'
    CHECK(kind IN ('plan','technical_prd','design_prd')),
  body TEXT NOT NULL DEFAULT '' CHECK(length(CAST(body AS BLOB)) <= 65536),
  digest TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, plan_id, kind)
);

CREATE TABLE local_plan_revisions(
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL CHECK(length(plan_id) > 0),
  revision_id TEXT NOT NULL CHECK(length(revision_id) > 0),
  aggregate_digest TEXT NOT NULL,
  tree_hash TEXT NOT NULL,
  documents_json TEXT NOT NULL,
  sub_plans_json TEXT NOT NULL,
  base_branch TEXT,
  base_commit TEXT,
  planned_against_commit TEXT,
  working_tree_dirty INTEGER NOT NULL DEFAULT 0 CHECK(working_tree_dirty IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, revision_id),
  UNIQUE(user_id, plan_id, revision_id)
);
CREATE INDEX local_plan_revisions_plan_idx
  ON local_plan_revisions(user_id, plan_id, created_at DESC);

DROP INDEX IF EXISTS plan_execution_scopes_repository_idx;
ALTER TABLE plan_execution_scopes RENAME TO legacy_plan_scopes_v18;
"#;

const MIGRATION_V19: &str = r#"
DROP TRIGGER IF EXISTS conversation_content_blocks_tenant_insert;
DROP TRIGGER IF EXISTS conversation_content_blocks_tenant_update;

CREATE TABLE artifact_objects_v19(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  sha256 TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK(byte_count >= 0),
  media_type TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN ('tool_output','patch','diff','other')),
  storage_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  entity_version INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER,
  UNIQUE(conversation_id, storage_path)
);

INSERT INTO artifact_objects_v19(
  id,user_id,conversation_id,sha256,byte_count,media_type,classification,
  storage_path,created_at,entity_version,deleted_at
)
SELECT
  artifact.id,
  artifact.user_id,
  COALESCE(
    (SELECT item.conversation_id
       FROM conversation_item_content_blocks AS block
       JOIN conversation_items AS item ON item.id=block.conversation_item_id
      WHERE block.artifact_id=artifact.id LIMIT 1),
    (SELECT item.conversation_id
       FROM conversation_item_artifacts AS link
       JOIN conversation_items AS item ON item.id=link.conversation_item_id
      WHERE link.artifact_id=artifact.id LIMIT 1),
    (SELECT turn.conversation_id
       FROM turn_execution_evidence AS evidence
       JOIN conversation_turns AS turn ON turn.id=evidence.turn_id
      WHERE evidence.patch_artifact_id=artifact.id
         OR evidence.verification_artifact_id=artifact.id LIMIT 1)
  ),
  artifact.sha256,
  artifact.byte_count,
  artifact.media_type,
  CASE artifact.classification
    WHEN 'message_attachment' THEN 'other'
    WHEN 'snapshot' THEN 'other'
    ELSE artifact.classification
  END,
  artifact.storage_path,
  artifact.created_at,
  artifact.entity_version,
  artifact.deleted_at
FROM artifact_objects AS artifact
WHERE COALESCE(
    (SELECT item.conversation_id
       FROM conversation_item_content_blocks AS block
       JOIN conversation_items AS item ON item.id=block.conversation_item_id
      WHERE block.artifact_id=artifact.id LIMIT 1),
    (SELECT item.conversation_id
       FROM conversation_item_artifacts AS link
       JOIN conversation_items AS item ON item.id=link.conversation_item_id
      WHERE link.artifact_id=artifact.id LIMIT 1),
    (SELECT turn.conversation_id
       FROM turn_execution_evidence AS evidence
       JOIN conversation_turns AS turn ON turn.id=evidence.turn_id
      WHERE evidence.patch_artifact_id=artifact.id
         OR evidence.verification_artifact_id=artifact.id LIMIT 1)
  ) IS NOT NULL;

DROP TABLE artifact_objects;
ALTER TABLE artifact_objects_v19 RENAME TO artifact_objects;
CREATE INDEX artifact_objects_conversation_idx
  ON artifact_objects(conversation_id) WHERE deleted_at IS NULL;

CREATE TRIGGER conversation_content_blocks_tenant_insert
BEFORE INSERT ON conversation_item_content_blocks
WHEN
  (SELECT user_id FROM conversation_items WHERE id = NEW.conversation_item_id) <> NEW.user_id
  OR (
    NEW.artifact_id IS NOT NULL
    AND (SELECT user_id FROM artifact_objects WHERE id = NEW.artifact_id) <> NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'content block tenant mismatch');
END;

CREATE TRIGGER conversation_content_blocks_tenant_update
BEFORE UPDATE OF user_id, conversation_item_id, artifact_id
ON conversation_item_content_blocks
WHEN
  (SELECT user_id FROM conversation_items WHERE id = NEW.conversation_item_id) <> NEW.user_id
  OR (
    NEW.artifact_id IS NOT NULL
    AND (SELECT user_id FROM artifact_objects WHERE id = NEW.artifact_id) <> NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'content block tenant mismatch');
END;
"#;

// Custom Terminal agents: a person's own coding CLI, launchable from the
// workspace like a curated one.
//
// Only *custom* definitions live here. Curated descriptors are compiled into
// the application and must never be duplicated into a database that would then
// disagree with the shipped catalog after an update.
//
// Two things this table deliberately does not own:
//   - Enablement. `harness_enablements` already models exactly this preference
//     per user, and its `harness_id` column is free text over a namespaced id
//     space, so curated and custom Terminal agents key into it without a second
//     table that could drift.
//   - Executable overrides for curated agents. `harness_installations` owns
//     those, keyed by the descriptor's `executable_key`, so a person who chose a
//     path while an agent was a chat harness keeps that choice after it becomes
//     a Terminal agent.
//
// `launch_args` and `probe_args` are JSON arrays of literal argv tokens. They
// are never a command string: nothing in the launch path parses, splits, or
// interprets them, and no shell ever sees them.
//
// `verified_at` is not nullable-by-accident. A custom definition can only be
// written by a path that just ran its probe successfully, so a NULL here means
// a record predates its verification and must not launch.
const MIGRATION_V20: &str = r#"
CREATE TABLE terminal_agent_definitions(
  user_id TEXT NOT NULL REFERENCES users(id),
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT,
  program TEXT NOT NULL,
  launch_args TEXT NOT NULL,
  probe_args TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  verified_at INTEGER,
  verified_version TEXT,
  schema_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, id)
);

CREATE INDEX terminal_agent_definitions_user_idx
  ON terminal_agent_definitions(user_id, enabled, label);
"#;

// Agent sessions join the provider files a coding agent owns with the
// conversations Exec owns, on `(harness_id, native_session_id)`. That pair is
// already recorded on every bound conversation; what it lacked was an index, so
// the lookup that runs before every resume was a scan of the table.
//
// The index is deliberately not unique. A history written before this feature
// existed can legitimately hold more than one conversation for one native
// session - a forked resume is the obvious case - and a migration that refused
// to apply to those databases would be a worse outcome than a lookup that
// resolves them by recency. Uniqueness is enforced where it can be enforced
// honestly: at adoption time, by claiming only a conversation whose
// `native_session_id` is still NULL.
//
// The partial predicate keeps unbound conversations - every draft chat - out of
// the index entirely.
const MIGRATION_V21: &str = r#"
CREATE INDEX conversations_native_session_idx
  ON conversations(user_id, harness_id, native_session_id)
  WHERE native_session_id IS NOT NULL;
"#;

// Loops: a reusable objective bound to a Project, and the Runs it produces.
//
// This Mac is the authority. The organization's Postgres carries a lagging
// projection so teammates can see that a Loop exists and how its Runs went, but
// nothing here waits on it: a laptop with no network still runs its Loops, and
// the outbox at the bottom of this migration catches up afterwards. That is the
// same division 000006_plans.sql already established, where disk owns the truth
// and the cloud indexes it.
//
// Every timestamp is milliseconds since the epoch and says so in its name. The
// rest of this schema stores seconds, and a lease that expires 1000 times too
// early is not the kind of mistake that announces itself, so the unit lives in
// the column name rather than in somebody's memory.
//
// These are the first STRICT tables in the database. They carry queue state,
// leases, and deadlines, where a value silently stored as text and later
// compared as a number is a scheduler that stops.
const MIGRATION_V22: &str = r#"
CREATE TABLE loops(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  objective TEXT NOT NULL,
  loop_type TEXT NOT NULL CHECK(loop_type IN ('goal', 'scheduled')),
  state TEXT NOT NULL CHECK(state IN ('enabled', 'paused')),
  schedule_local_time TEXT,
  schedule_weekdays INTEGER,
  schedule_timezone TEXT,
  max_run_seconds INTEGER NOT NULL CHECK(max_run_seconds BETWEEN 60 AND 86400),
  version INTEGER NOT NULL CHECK(version > 0),
  -- The instant of the next occurrence, and the latest occurrence already
  -- considered. Both are resolved UTC, so a timezone database update changes
  -- future occurrences without rewriting the identity of an admitted Run.
  next_due_at_ms INTEGER,
  schedule_cursor_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  deleted_at_ms INTEGER,
  CHECK(length(name) BETWEEN 1 AND 120),
  CHECK(length(objective) BETWEEN 1 AND 16384),
  -- Daily is the mask 127. There is deliberately no second field saying so.
  CHECK(
    (loop_type = 'goal'
      AND schedule_local_time IS NULL AND schedule_weekdays IS NULL AND schedule_timezone IS NULL)
    OR
    (loop_type = 'scheduled'
      AND schedule_local_time IS NOT NULL AND schedule_timezone IS NOT NULL
      AND schedule_weekdays BETWEEN 1 AND 127)
  )
) STRICT;

-- Schedule reconciliation walks enabled, undeleted Loops in due order.
CREATE INDEX loops_due_idx ON loops(user_id, state, next_due_at_ms)
  WHERE deleted_at_ms IS NULL;
CREATE INDEX loops_repository_idx ON loops(user_id, repository_id, updated_at_ms DESC)
  WHERE deleted_at_ms IS NULL;

-- One occurrence of one Loop.
--
-- The definition fields are snapshotted rather than joined. A Run is a record of
-- what this Mac was asked to do at the moment it was admitted, and editing a
-- Loop must not rewrite the history of what already ran under the old wording.
CREATE TABLE loop_runs(
  id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL REFERENCES loops(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('goal_initial', 'schedule', 'run_now')),
  scheduled_for_ms INTEGER,
  -- The idempotency identity of the trigger, derived only from validated opaque
  -- ids and a resolved UTC instant, never from a name or an objective. It is
  -- what makes a clock that jumps backwards, or a reconciliation pass that runs
  -- twice, produce one Run instead of two.
  activation_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN (
    'queued', 'preparing', 'ready', 'blocked', 'failed', 'time_limit_exceeded', 'stopped')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  definition_version INTEGER NOT NULL CHECK(definition_version > 0),
  snapshot_name TEXT NOT NULL,
  snapshot_objective TEXT NOT NULL,
  snapshot_max_run_seconds INTEGER NOT NULL CHECK(snapshot_max_run_seconds BETWEEN 60 AND 86400),
  -- Fixed before any filesystem work so a retry writes a byte-identical report.
  report_timestamp_ms INTEGER NOT NULL,
  -- Set when the Run reaches ready, from its snapshotted limit. A retry never
  -- extends it, and the limit never burns while the Run is queued.
  deadline_at_ms INTEGER,
  started_at_ms INTEGER,
  terminal_at_ms INTEGER,
  reason_code TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK((trigger_kind = 'schedule') = (scheduled_for_ms IS NOT NULL)),
  CHECK(status <> 'ready' OR (deadline_at_ms IS NOT NULL AND started_at_ms IS NOT NULL)),
  CHECK((status IN ('failed', 'time_limit_exceeded', 'stopped')) = (terminal_at_ms IS NOT NULL)),
  -- A state a person is expected to act on has to say why.
  CHECK(status NOT IN ('blocked', 'failed') OR reason_code IS NOT NULL)
) STRICT;

-- One Loop has at most one Run doing something, and at most one waiting behind
-- it. Both are partial unique indexes rather than application checks, because
-- two admission paths racing is exactly when an application check is skipped.
CREATE UNIQUE INDEX loop_runs_one_active_idx ON loop_runs(loop_id)
  WHERE status IN ('preparing', 'ready');
CREATE UNIQUE INDEX loop_runs_one_queued_idx ON loop_runs(loop_id)
  WHERE status = 'queued';
-- Capacity counts by Project, and history reads by Loop.
CREATE INDEX loop_runs_capacity_idx ON loop_runs(repository_id, status);
CREATE INDEX loop_runs_loop_created_idx ON loop_runs(loop_id, created_at_ms DESC);
CREATE INDEX loop_runs_attention_idx ON loop_runs(user_id, status, updated_at_ms DESC);

-- The durable queue. SQLite is the source of truth for what work exists; the
-- in-process wake channel is a hint, never the only copy.
--
-- There is no reconciling state and no process identity. This release starts no
-- long-lived process, and every side effect a worker performs is idempotent
-- under the Run id, so an expired lease is recovered by bumping the fence and
-- queueing the job again rather than by proving what an unknown process did.
CREATE TABLE loop_run_jobs(
  run_id TEXT PRIMARY KEY REFERENCES loop_runs(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('queued', 'claimed', 'succeeded', 'dead', 'cancelled')),
  -- No ceiling here on purpose. The retry limit is a tuned constant in Rust with
  -- a test; encoding it as a constraint turns exhaustion into a failed write and
  -- makes changing it cost a migration.
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  -- Incremented on every claim. A worker whose lease expired cannot settle a job
  -- that has since been claimed by somebody else.
  fence INTEGER NOT NULL DEFAULT 0 CHECK(fence >= 0),
  claimed_by TEXT,
  lease_until_ms INTEGER,
  not_before_ms INTEGER NOT NULL,
  last_reason_code TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK((state = 'claimed') = (claimed_by IS NOT NULL AND lease_until_ms IS NOT NULL)),
  CHECK(state <> 'dead' OR last_reason_code IS NOT NULL)
) STRICT;

CREATE INDEX loop_run_jobs_claim_idx ON loop_run_jobs(state, not_before_ms);
CREATE INDEX loop_run_jobs_lease_idx ON loop_run_jobs(state, lease_until_ms);

-- The isolated workspace a Run owns.
--
-- The row is written before any Git work so a crash leaves evidence of what was
-- being created rather than an anonymous directory. The Thread row remains the
-- only owner of the worktree path; this table never duplicates it. thread_id
-- carries no foreign key because the allocation is deliberately recorded before
-- the Thread exists.
CREATE TABLE loop_workspaces(
  run_id TEXT PRIMARY KEY REFERENCES loop_runs(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL UNIQUE,
  branch_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved', 'provisioned')),
  claim_fence INTEGER NOT NULL CHECK(claim_fence >= 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

-- Where a Run's report was written.
--
-- The file lives inside the Run's worktree, at a path relative to the repository
-- root, and it is meant to be committed. That is the point: once it is on the
-- main branch, every teammate gets it with an ordinary pull, a later Run of the
-- same Loop can read what the previous one concluded, and a coding agent working
-- in the repository finds it where the rest of `.exec` already lives.
--
-- Because the path is repository-relative it resolves in two places without
-- translation: the Run's own worktree on the Mac that produced it, and any
-- clone that has pulled the commit. relative_path is derived from validated
-- ids, never from user text.
CREATE TABLE loop_run_reports(
  run_id TEXT PRIMARY KEY REFERENCES loop_runs(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK(byte_length BETWEEN 1 AND 65536),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  written_at_ms INTEGER NOT NULL,
  CHECK(relative_path NOT LIKE '/%' AND relative_path NOT LIKE '%..%')
) STRICT;

-- Why a due occurrence did, or did not, become a Run.
--
-- "Why did my Loop not run last night" is the question this feature will be
-- asked most, and a counter of skips cannot answer it. Each row is one decision
-- with a finite reason code. The table is swept to a bounded number of rows per
-- Loop, because diagnostics that grow without limit become the problem.
CREATE TABLE loop_admission_decisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loop_id TEXT NOT NULL REFERENCES loops(id) ON DELETE CASCADE,
  occurrence_ms INTEGER,
  decided_at_ms INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('admitted', 'skipped')),
  reason_code TEXT NOT NULL,
  run_id TEXT
) STRICT;

CREATE INDEX loop_admission_decisions_loop_idx
  ON loop_admission_decisions(loop_id, decided_at_ms DESC, id DESC);

-- One operating-system notification per Run state, at most once.
--
-- The drainer marks a row attempted before it calls the operating system, which
-- accepts a narrow window where a crash loses the notification, and refuses the
-- alternative where a restart delivers the same one repeatedly. The durable
-- attention shown in the app does not depend on this table at all.
CREATE TABLE loop_notification_effects(
  run_id TEXT NOT NULL REFERENCES loop_runs(id) ON DELETE CASCADE,
  run_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending', 'attempted')),
  available_at_ms INTEGER NOT NULL,
  attempted_at_ms INTEGER,
  PRIMARY KEY(run_id, run_version),
  CHECK((state = 'attempted') = (attempted_at_ms IS NOT NULL))
) STRICT;

CREATE INDEX loop_notification_effects_pending_idx
  ON loop_notification_effects(state, available_at_ms);

-- Work owed to the organization's read model.
--
-- One row per target, not one per transition. A payload is complete state, so a
-- newer one supersedes an older one entirely: an offline burst of ten changes
-- drains as one request instead of ten, and no version gap can ever form.
-- serial_key is the Loop, so two projections about one Loop cannot be in flight
-- at once and cannot arrive out of order.
CREATE TABLE loop_sync_outbox(
  target_kind TEXT NOT NULL CHECK(target_kind IN ('loop', 'run')),
  target_id TEXT NOT NULL,
  serial_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  loop_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(length(payload) BETWEEN 2 AND 65536),
  payload_version INTEGER NOT NULL CHECK(payload_version > 0),
  state TEXT NOT NULL CHECK(state IN ('pending', 'claimed', 'dead')),
  claimed_by TEXT,
  lease_until_ms INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  not_before_ms INTEGER NOT NULL,
  last_reason_code TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY(target_kind, target_id),
  CHECK((state = 'claimed') = (claimed_by IS NOT NULL AND lease_until_ms IS NOT NULL)),
  CHECK(state <> 'dead' OR last_reason_code IS NOT NULL)
) STRICT;

CREATE INDEX loop_sync_outbox_claim_idx
  ON loop_sync_outbox(user_id, organization_id, state, not_before_ms);
CREATE INDEX loop_sync_outbox_serial_idx ON loop_sync_outbox(serial_key, state);
"#;

// A Run that went wrong stays wrong forever unless somebody can say "I have
// seen this".
//
// Attention is derived from Run status, and a Run's status is history: it is
// the record of what happened and must not be rewritten to clear a banner. So
// acknowledgement is its own fact beside the status, and the surfaces that ask
// "what needs me" filter on it. The column is nullable because the absence of
// an acknowledgement is the normal case and deserves no row-level ceremony.
//
// The index carries the same predicate the attention query uses, so the sweep
// that powers Home stays a bounded index read as history grows.
//
// The report gains the commit that carries it. A report written into a Run's
// worktree and never committed exists only as long as that directory does, so
// the workspace can never be reclaimed without destroying it. Committing the
// report on the Run's own branch moves it into the repository's object store,
// where it survives the worktree, stays readable, and is already in the shape a
// person needs to publish it. The column records which commit that was, so
// reading a report after the workspace is gone is a lookup rather than a guess.
const MIGRATION_V23: &str = r#"
ALTER TABLE loop_runs ADD COLUMN attention_ack_at_ms INTEGER;
ALTER TABLE loop_run_reports ADD COLUMN commit_sha TEXT;

DROP INDEX IF EXISTS loop_runs_attention_idx;
CREATE INDEX loop_runs_attention_idx
  ON loop_runs(user_id, status, updated_at_ms DESC)
  WHERE attention_ack_at_ms IS NULL;
"#;

// A schedule cannot fire while Exec is not running, and a person asking "why
// did my Loop not run last night" deserves an answer better than a guess. A
// monotonic clock cannot give one: it is reset by every restart and says
// nothing about the hours the process did not exist. This records the last
// moment Exec was demonstrably doing background work, in wall-clock time, so a
// gap in that record is evidence rather than inference.
const MIGRATION_V24: &str = r#"
CREATE TABLE loop_availability(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  observed_at_ms INTEGER NOT NULL
) STRICT;
"#;

// One workspace per Loop, not one per Run.
//
// A Run's workspace is a full checkout. Keyed by Run, a Loop that runs nightly
// produced a new one every night, and the expensive part is not the checkout:
// it is everything a checkout does not contain. `node_modules`, `target`, and
// `.venv` are ignored by Git, so they are absent from a fresh worktree and are
// rebuilt from nothing by whatever runs there - once per Run, forever.
//
// A Loop can only ever have one Run executing at a time, which is what makes
// the Loop the right owner: its Runs are sequential, so they can share one
// directory and reuse everything in it that Git does not track. Disk then
// settles at one checkout per Loop instead of growing with history.
//
// `last_run_id` is which Run most recently used the workspace. It is what the
// reaper's retention questions are asked about, and what decides whether the
// report a person is reading is still the one in the working tree.
const MIGRATION_V25: &str = r#"
ALTER TABLE loop_workspaces RENAME TO loop_workspaces_by_run;

CREATE TABLE loop_workspaces(
  loop_id TEXT PRIMARY KEY REFERENCES loops(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL UNIQUE,
  branch_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved', 'provisioned')),
  last_run_id TEXT NOT NULL REFERENCES loop_runs(id) ON DELETE CASCADE,
  claim_fence INTEGER NOT NULL CHECK(claim_fence >= 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX loop_workspaces_last_run_idx ON loop_workspaces(last_run_id);

-- Each Loop adopts the workspace of its most recent Run, keeping that Run's
-- thread_id so the directory already on disk is adopted rather than abandoned.
-- The other rows are dropped: their directories belong to Thread rows, which
-- are how Exec has always owned and removed a workspace.
INSERT INTO loop_workspaces(loop_id, thread_id, branch_name, state, last_run_id,
                            claim_fence, created_at_ms, updated_at_ms)
SELECT r.loop_id, w.thread_id, w.branch_name, w.state, w.run_id, w.claim_fence,
       w.created_at_ms, MAX(w.updated_at_ms)
FROM loop_workspaces_by_run w
JOIN loop_runs r ON r.id = w.run_id
GROUP BY r.loop_id;

DROP TABLE loop_workspaces_by_run;
"#;

// One inbox, every producer.
//
// Two shapes share this table because mixing them is what makes notification
// systems rot. An **event** happened and is true forever: a Run finished, a
// digest of what was due while Exec was away. An **alert** is true right now: a
// Run is blocked, a plan is blocked, six plan tasks need evidence. An alert has
// to stop being shown when its condition ends - including when somebody else
// ends it, on another computer - and an event must never stop being shown
// because a later state changed. `shape` is the column every rule below reads.
//
// `dedupe_key` is the identity of the thing being said. For an alert it is the
// kind and its subject, so re-observing a condition updates one row instead of
// growing a list. For an event it includes a version or an instant, so a pass
// that runs twice writes once. Every producer is therefore idempotent by
// construction rather than by care.
//
// `occurred_at_ms` and `observed_at_ms` are separate because a plan blocked by a
// teammate at nine can reach this computer at two. The list is ordered by when
// it happened; whether to interrupt somebody is decided by when Exec learned.
//
// `read_at_ms` and `dismissed_at_ms` belong to the person. No producer and no
// background pass may write them. Everything else is written only by producers.
//
// `params` carries ids and counts, never prose: the sentence a person reads is
// built in the interface, so copy is not a migration and nothing internal can
// leak into somebody's inbox.
const MIGRATION_V26: &str = r#"
CREATE TABLE notifications(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  shape TEXT NOT NULL CHECK(shape IN ('alert', 'event')),
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('action', 'info')),
  dedupe_key TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  group_key TEXT,
  project_id TEXT,
  reason_code TEXT,
  params TEXT NOT NULL CHECK(length(params) BETWEEN 2 AND 4096),
  item_count INTEGER NOT NULL CHECK(item_count >= 1),
  version INTEGER NOT NULL CHECK(version >= 1),
  occurred_at_ms INTEGER NOT NULL,
  observed_at_ms INTEGER NOT NULL,
  resolved_at_ms INTEGER,
  delivered_at_ms INTEGER,
  read_at_ms INTEGER,
  dismissed_at_ms INTEGER,
  -- An event cannot resolve. It did not stop having happened.
  CHECK(shape = 'alert' OR resolved_at_ms IS NULL)
) STRICT;

CREATE UNIQUE INDEX notifications_identity_idx
  ON notifications(user_id, organization_id, dedupe_key);

-- The inbox, and the badge, and the per-source rail counts: one index each,
-- because each is a different question asked on every refresh.
CREATE INDEX notifications_inbox_idx
  ON notifications(user_id, organization_id, occurred_at_ms DESC, id DESC)
  WHERE dismissed_at_ms IS NULL;

CREATE INDEX notifications_unread_idx
  ON notifications(user_id, organization_id)
  WHERE read_at_ms IS NULL AND dismissed_at_ms IS NULL AND resolved_at_ms IS NULL;

CREATE INDEX notifications_open_idx
  ON notifications(user_id, organization_id, source)
  WHERE shape = 'alert' AND resolved_at_ms IS NULL AND dismissed_at_ms IS NULL;

CREATE INDEX notifications_delivery_idx
  ON notifications(user_id, observed_at_ms)
  WHERE delivered_at_ms IS NULL;
"#;

// Orchestration: a Managed chat that delegates, and the workers it delegated to.
//
// Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
//
// The unit of coordination is an Orchestration Run: one parent conversation,
// one thread worktree, and the workers it started. Everything a worker *is* -
// its transcript, its phase, its last activity - already lives in
// `conversations` and `conversation_items`, because a delegated worker is an
// ordinary Managed conversation. Nothing here duplicates that. What is stored
// below is only what the ledger cannot answer: who asked for this worker, under
// which role, on which attempt, holding which write lease, and whether the
// parent has acknowledged the result yet.
//
// Deriving worker phase from `conversations.state` rather than mirroring it is
// the reason two surfaces cannot disagree about whether a worker is working.
// A mirror needs an event pipeline, and a missed event in that pipeline is a
// worker that is shown as running forever.
//
// This migration owns only *machine execution* state: runs, workers, attempts,
// observations, plan decisions, and the worktree write lease. It deliberately
// stores no configuration. Orchestration settings, roles, and skills are
// organization configuration and live in Postgres behind the Go API, because
// they belong to a team rather than to one laptop, exactly as organizations and
// members already do. SQLite only ever carries what one machine is doing right
// now, which is why a role or a setting name appears nowhere below - a worker
// snapshots the role facts it was admitted under, and nothing here can be
// answered by another person's computer.
//
// Every timestamp here is milliseconds and says so, matching the Loops tables
// and deliberately unlike the seconds used by the older ledger columns.
const MIGRATION_V27: &str = r#"
CREATE TABLE orchestration_runs(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('active', 'settled')),
  acknowledged_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  -- A settled run is by definition acknowledged, and an active one cannot be.
  CHECK((state = 'settled') = (acknowledged_at_ms IS NOT NULL))
) STRICT;

-- One conversation is a parent of at most one live run. Without this a double
-- click, or two windows, delegates twice and each half of the UI believes it
-- owns the workers.
CREATE UNIQUE INDEX orchestration_runs_active_parent_idx
  ON orchestration_runs(parent_conversation_id) WHERE state = 'active';

CREATE INDEX orchestration_runs_thread_idx
  ON orchestration_runs(user_id, thread_id) WHERE state = 'active';

-- One logical worker. `role_name` and `mutation_capability` are snapshots taken
-- at admission: renaming a role later must not rewrite what already happened,
-- and a role turned mutating later must not retroactively make a finished
-- read-only worker look like a writer.
CREATE TABLE orchestration_workers(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  role_name TEXT NOT NULL,
  planner INTEGER NOT NULL CHECK(planner IN (0, 1)),
  mutation_capability TEXT NOT NULL CHECK(mutation_capability IN ('read_only', 'mutating')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  state TEXT NOT NULL CHECK(state IN ('starting', 'active', 'completed', 'stopped', 'failed')),
  current_generation INTEGER NOT NULL CHECK(current_generation >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX orchestration_workers_run_idx ON orchestration_workers(run_id);

-- One attempt at running that worker on one candidate. A model is never swapped
-- underneath a live session: a fallback is a new generation with its own tab, so
-- the original transcript stays a truthful record of what that agent did.
CREATE TABLE orchestration_worker_attempts(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  candidate_position INTEGER NOT NULL CHECK(candidate_position >= 0),
  interface_mode TEXT NOT NULL CHECK(interface_mode IN ('managed', 'terminal')),
  harness_id TEXT NOT NULL,
  model_id TEXT,
  child_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  terminal_slot_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('admitting', 'running', 'succeeded', 'failed', 'stopped')),
  failure_code TEXT,
  -- Terminal workers have no child conversation to derive phase from, so their
  -- observed working/waiting/idle state is a durable fact here. NULL for a
  -- managed worker, whose phase is derived from its conversation instead.
  activity_state TEXT CHECK(activity_state IS NULL OR activity_state IN
    ('working', 'waiting_input', 'idle')),
  activity_at_ms INTEGER,
  -- Set the moment work could have reached the shared worktree. It is what
  -- separates a safe automatic fallback from a recovery the parent must choose.
  may_have_mutated INTEGER NOT NULL CHECK(may_have_mutated IN (0, 1)),
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  PRIMARY KEY(worker_id, generation),
  -- A settled attempt has an end, and a live one does not.
  CHECK((state IN ('succeeded', 'failed', 'stopped')) = (ended_at_ms IS NOT NULL))
) STRICT;

CREATE INDEX orchestration_worker_attempts_conversation_idx
  ON orchestration_worker_attempts(child_conversation_id)
  WHERE child_conversation_id IS NOT NULL;

-- What Exec actually observed, never a guessed percentage or an ETA. Live phase
-- is derived from the child conversation, so only the facts the ledger cannot
-- answer are recorded here: admission, terminal settlement, and the moments a
-- worker needed its parent.
CREATE TABLE orchestration_worker_observations(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  observed_at_ms INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('admitted', 'working', 'needs_parent', 'settled', 'unknown')),
  activity_text TEXT CHECK(activity_text IS NULL OR length(activity_text) <= 240),
  reason_code TEXT CHECK(reason_code IS NULL OR length(reason_code) <= 64),
  PRIMARY KEY(worker_id, generation, sequence)
) STRICT;

-- A broad implementation needs a confirmed direction before an Implementer may
-- mutate anything. Either a plan was confirmed, or the parent recorded, in
-- words, why this work does not need one.
CREATE TABLE orchestration_plan_decisions(
  run_id TEXT PRIMARY KEY REFERENCES orchestration_runs(id) ON DELETE CASCADE,
  plan_id TEXT,
  decision TEXT NOT NULL CHECK(decision IN ('confirmed', 'skipped')),
  decided_by TEXT NOT NULL CHECK(decided_by IN ('parent', 'user')),
  decided_at_ms INTEGER NOT NULL,
  skip_reason TEXT,
  CHECK(decision <> 'confirmed' OR plan_id IS NOT NULL),
  CHECK(decision <> 'skipped' OR (skip_reason IS NOT NULL AND length(skip_reason) >= 8))
) STRICT;

-- One writer per shared worktree. The primary key is the whole enforcement:
-- a second mutation-capable admission cannot insert, so it queues instead of
-- racing the first one through the same files.
CREATE TABLE worktree_write_leases(
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  holder_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  holder_generation INTEGER NOT NULL CHECK(holder_generation >= 1),
  holder_kind TEXT NOT NULL CHECK(holder_kind IN ('managed', 'terminal')),
  fence INTEGER NOT NULL CHECK(fence >= 1),
  acquired_at_ms INTEGER NOT NULL
) STRICT;

-- The fence outlives the lease on purpose. Reusing 1 after every release would
-- let a stale holder's late transition look current; a counter that only ever
-- goes up cannot.
CREATE TABLE worktree_write_lease_fences(
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  next_fence INTEGER NOT NULL CHECK(next_fence >= 1)
) STRICT;

-- Where Exec's own skill files were published, and what it found there. This is
-- machine state rather than account state: the files are on this computer, and
-- switching account does not move them.
CREATE TABLE orchestration_skill_installations(
  destination TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('installed', 'conflict', 'unavailable')),
  conflict_detail TEXT,
  observed_at_ms INTEGER NOT NULL,
  PRIMARY KEY(destination, skill_name)
) STRICT;
"#;

const MIGRATION_V28: &str = r#"
-- Durable, content-free diagnostics for why one binding was quarantined.
--
-- The generic `integrity_code` only records that a host session was
-- quarantined. These record which specific fault tripped it, the offending
-- event's id, and a bounded structural detail (sequence counters, or a ledger
-- reason such as `too_large:payload_json:16400`). Persisting them is what turns
-- an unreproducible "the response was not saved" into a proven root cause on the
-- next occurrence. By construction they carry no user or model content.
ALTER TABLE conversation_turns ADD COLUMN integrity_category TEXT;
ALTER TABLE conversation_turns ADD COLUMN integrity_event_id TEXT;
ALTER TABLE conversation_turns ADD COLUMN integrity_detail TEXT;
"#;

const MIGRATION_V29: &str = r#"
-- One current-state child-agent task per explicitly identified vendor thread.
--
-- These lifecycle rows are intentionally separate from conversation_items:
-- child activity is operational state for the parent conversation, not text or
-- tool output that belongs in the parent's transcript. `spawn_turn_id` is
-- immutable in the writer and ties a task to the parent turn that created it.
CREATE TABLE harness_subagent_tasks(
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  spawn_turn_id TEXT NOT NULL REFERENCES conversation_turns(id) ON DELETE RESTRICT,
  task_label TEXT NOT NULL,
  task_role TEXT,
  status TEXT NOT NULL CHECK(status IN (
    'working', 'waiting', 'idle', 'completed', 'failed', 'interrupted'
  )),
  last_event_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  PRIMARY KEY(conversation_id, task_id),
  UNIQUE(conversation_id, last_event_id)
) STRICT;
CREATE INDEX harness_subagent_tasks_conversation_status_idx
  ON harness_subagent_tasks(conversation_id, status, updated_at);
"#;

const MIGRATION_V30: &str = r#"
-- Canonical runtime facts for PTY-backed workers. These are deliberately not
-- conversation events: terminal workers have no Harness Host binding. The JSON
-- is generated-schema data and contains no terminal text; `sequence` is local
-- to the durable worker attempt and gives replay a strict order.
CREATE TABLE orchestration_terminal_runtime_events(
  worker_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 256),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 256),
  event_type TEXT NOT NULL CHECK(event_type IN (
    'turn.started', 'content.delta', 'turn.aborted', 'runtime.error'
  )),
  event_json TEXT NOT NULL CHECK(length(event_json) BETWEEN 1 AND 1024),
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY(worker_id, generation, sequence),
  UNIQUE(worker_id, generation, event_id),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX orchestration_terminal_runtime_events_worker_turn_idx
  ON orchestration_terminal_runtime_events(worker_id, generation, turn_id, sequence);
"#;

const MIGRATION_V31: &str = r#"
-- Durable parent mailbox: one ordered message stream per worker generation.
--
-- A worker is an ordinary conversation whose phase already lives in the
-- ledger; what the ledger cannot answer is what the worker asked its parent.
-- Each row is one such message with a per-generation sequence, an idempotency
-- key supplied by the writer, and delivery/acknowledgement stamps owned by
-- the parent drain. `payload_digest` is a caller-side hint and is not stored:
-- the idempotency key is the dedupe identity.
CREATE TABLE orchestration_mailbox(
  entry_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  kind TEXT NOT NULL CHECK(kind IN ('started', 'progress', 'question', 'report', 'terminal')),
  payload_text TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 256),
  created_at_ms INTEGER NOT NULL,
  delivered_at_ms INTEGER,
  acknowledged_at_ms INTEGER,
  UNIQUE(worker_id, generation, idempotency_key),
  UNIQUE(worker_id, generation, sequence)
) STRICT;
CREATE INDEX orchestration_mailbox_worker_seq_idx
  ON orchestration_mailbox(worker_id, generation, sequence);
"#;

const MIGRATION_V32: &str = r#"
-- Delegation idempotency and the bounded capacity queue.
--
-- `orchestration_idempotency` maps a caller-supplied start key to the worker
-- it created, so a retried `delegate start` returns the original worker
-- instead of starting a second one. Keys are caller-scoped and carry no
-- content: the worker row is the record.
--
-- `orchestration_queued_requests` holds start requests refused only for lack
-- of capacity. The run does not exist yet - admission creates it at drain -
-- so the queue stores the request, not a worker. A row is claimed by one
-- drain, revalidated through the full eligibility gate, and either started
-- or settled as an expired worker with a terminal mailbox receipt.
CREATE TABLE orchestration_idempotency(
  idempotency_key TEXT PRIMARY KEY CHECK(length(idempotency_key) BETWEEN 1 AND 256),
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE orchestration_queued_requests(
  queue_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  title TEXT NOT NULL,
  requested_agent_id TEXT,
  idempotency_key TEXT UNIQUE,
  deadline_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX orchestration_queued_requests_drain_idx
  ON orchestration_queued_requests(deadline_ms, created_at_ms);
"#;

const MIGRATION_V33: &str = r#"
-- A worker route chooses its effort together with its model. Persist the
-- snapshot on every local attempt so a reopened worker records the exact
-- first-turn configuration that was sent to the harness.
ALTER TABLE orchestration_worker_attempts
  ADD COLUMN model_effort TEXT CHECK(length(model_effort) BETWEEN 1 AND 64);
"#;

const MIGRATION_V34: &str = r#"
-- Parent-owned outcome for every accepted delegated-start request. Unlike a
-- mailbox entry, this may exist before a worker is admitted, so a refusal is
-- visible after reload without fabricating a worker or terminal.
CREATE TABLE orchestration_delegation_receipts(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  idempotency_key TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending', 'queued', 'started', 'refused', 'settled')),
  worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE SET NULL,
  queue_id TEXT,
  failure_code TEXT,
  failure_message TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX orchestration_delegation_receipts_user_key_idx
  ON orchestration_delegation_receipts(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX orchestration_delegation_receipts_run_idx
  ON orchestration_delegation_receipts(run_id, created_at_ms, id);
CREATE INDEX orchestration_delegation_receipts_queue_idx
  ON orchestration_delegation_receipts(queue_id) WHERE queue_id IS NOT NULL;
"#;

const MIGRATION_V35: &str = r#"
-- A queued delegated start no longer expires on a clock.
--
-- The wall-clock deadline was the wrong mechanism. Work inside a multi-week
-- plan can legitimately wait days for capacity, and a 24h timer destroyed it
-- with a failure the parent did not cause and could not prevent. Time is not
-- evidence that a request became unstartable.
--
-- Cancellation is now cause-based: a queued request ends only when something
-- observable makes it unstartable - its run stopped, its role was deleted, its
-- parent went away. Age is still recorded in `created_at_ms` and surfaced as a
-- staleness signal, which informs the orchestrator instead of overruling it.
DROP INDEX orchestration_queued_requests_drain_idx;
ALTER TABLE orchestration_queued_requests DROP COLUMN deadline_ms;
CREATE INDEX orchestration_queued_requests_drain_idx
  ON orchestration_queued_requests(created_at_ms);
"#;

const MIGRATION_V36: &str = r#"
-- Join a delegated worker to the plan task it executes.
--
-- Without this link the board can show a plan and its tasks but never who is
-- working on them, and an orchestrator has to hold the task-to-worker mapping
-- in its own context: the one place that does not survive a restart. NULL
-- stays valid and means the worker was started outside any plan.
ALTER TABLE orchestration_workers
  ADD COLUMN exec_task_id TEXT
  CHECK(exec_task_id IS NULL OR length(exec_task_id) BETWEEN 1 AND 128);
ALTER TABLE orchestration_queued_requests
  ADD COLUMN exec_task_id TEXT
  CHECK(exec_task_id IS NULL OR length(exec_task_id) BETWEEN 1 AND 128);
CREATE INDEX orchestration_workers_task_idx
  ON orchestration_workers(exec_task_id) WHERE exec_task_id IS NOT NULL;
"#;

const MIGRATION_V37: &str = r#"
-- Wake bookkeeping for one orchestrator, so the scheduler's decisions
-- survive a restart.
--
-- Without durable state a daemon restart would reset every budget and every
-- debounce, which turns a crash loop into a wake loop. `last_wake_at_ms`
-- anchors both the coalescing window and the heartbeat;
-- `pending_mail_at_last_wake` is what makes "is there anything NEW to say"
-- answerable, so a parent that reads without acknowledging is not woken
-- forever.
CREATE TABLE orchestration_parent_wakes(
  run_id TEXT PRIMARY KEY REFERENCES orchestration_runs(id) ON DELETE CASCADE,
  last_wake_at_ms INTEGER NOT NULL,
  pending_mail_at_last_wake INTEGER NOT NULL DEFAULT 0,
  window_started_at_ms INTEGER NOT NULL,
  wakes_in_window INTEGER NOT NULL DEFAULT 0,
  -- Why the most recent evaluation did not wake. Kept because "nothing
  -- happened" is the hardest orchestration failure to diagnose after it.
  last_skip_reason TEXT,
  updated_at_ms INTEGER NOT NULL
) STRICT;
"#;

const MIGRATION_V38: &str = r#"
-- Autonomous wakes become a ceiling that a person clears, not a rate that
-- heals on its own.
--
-- A rolling window throttles a runaway loop forever but never stops it and
-- never asks anybody. Unattended progress needs a point at which someone
-- looks at what was produced, so the count is now cumulative and only a
-- human "continue" resets it.
--
-- `stalled_workers_at_last_wake` mirrors the mail counter for the other
-- milestone: a worker that dies without settling writes no mailbox entry, so
-- its silence is the event, and this is what stops the same silence from
-- being reported over and over.
ALTER TABLE orchestration_parent_wakes
  ADD COLUMN stalled_workers_at_last_wake INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orchestration_parent_wakes
  ADD COLUMN paused_at_ms INTEGER;
"#;

// The V39 reset is intentionally clean-slate: replaced local execution state
// is not transformed into a new shape. The dynamic drop happens immediately
// before this DDL, after foreign-key checks are suspended for the transaction.
const MIGRATION_V39: &str = r#"
CREATE TABLE goals(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL DEFAULT '',
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  objective TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK(origin IN ('chat', 'plan', 'schedule')),
  plan_id TEXT,
  schedule_json TEXT,
  schedule_state TEXT CHECK(schedule_state IN ('enabled', 'paused')),
  schedule_max_run_seconds INTEGER
    CHECK(schedule_max_run_seconds BETWEEN 60 AND 2592000),
  next_due_at_ms INTEGER,
  schedule_cursor_ms INTEGER,
  priority TEXT NOT NULL DEFAULT 'none'
    CHECK(priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  archived_at_ms INTEGER,
  UNIQUE(user_id, repository_id, slug),
  UNIQUE(repository_id, key),
  CHECK((schedule_json IS NULL) = (schedule_state IS NULL)),
  CHECK(schedule_json IS NULL OR schedule_max_run_seconds IS NOT NULL)
) STRICT;

CREATE TABLE runs(
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK(attempt_no > 0),
  trigger TEXT NOT NULL CHECK(trigger IN ('chat', 'plan', 'schedule', 'manual')),
  activation_key TEXT UNIQUE,
  scheduled_for_ms INTEGER,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  reseat_count INTEGER NOT NULL DEFAULT 0 CHECK(reseat_count >= 0),
  phase TEXT NOT NULL CHECK(phase IN (
    'planning', 'preparing', 'running', 'needs_human', 'review', 'settled'
  )),
  outcome TEXT CHECK(outcome IN (
    'succeeded', 'failed', 'stopped', 'time_limit_exceeded'
  )),
  brief_snapshot TEXT NOT NULL,
  plan_revision_id TEXT,
  max_run_seconds INTEGER NOT NULL CHECK(max_run_seconds BETWEEN 60 AND 2592000),
  report_timestamp_ms INTEGER NOT NULL,
  deadline_at_ms INTEGER,
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  acknowledged_at_ms INTEGER,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK((phase = 'settled') = (outcome IS NOT NULL)),
  UNIQUE(goal_id, attempt_no)
) STRICT;

CREATE TABLE run_jobs(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('queued', 'claimed', 'succeeded', 'dead', 'cancelled')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  fence INTEGER NOT NULL DEFAULT 0 CHECK(fence >= 0),
  claimed_by TEXT,
  lease_until_ms INTEGER,
  not_before_ms INTEGER NOT NULL DEFAULT 0,
  last_reason_code TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

-- Run report content remains under .exec/goals. This is bounded metadata for
-- retention and authorized report lookup, not a second report writer.
CREATE TABLE run_reports(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK(byte_length >= 0),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  written_at_ms INTEGER NOT NULL,
  commit_sha TEXT
) STRICT;

-- The scheduler records availability as durable evidence for downtime
-- classification. It cannot infer this from a monotonic process clock.
CREATE TABLE goal_schedule_availability(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  observed_at_ms INTEGER NOT NULL
) STRICT;

-- Skipped occurrences are durable facts rather than retries. The bounded
-- history explains a missed schedule without manufacturing another Run.
CREATE TABLE goal_schedule_decisions(
  id INTEGER PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  occurrence_ms INTEGER,
  decided_at_ms INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('admitted', 'skipped')),
  reason_code TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL
) STRICT;
CREATE INDEX goal_schedule_decisions_goal_idx
  ON goal_schedule_decisions(goal_id, decided_at_ms DESC, id DESC);

-- OS delivery is best effort, while the effect must be recorded exactly once
-- per Run version so retries cannot create duplicate notifications.
CREATE TABLE run_notification_effects(
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  run_version INTEGER NOT NULL CHECK(run_version > 0),
  state TEXT NOT NULL CHECK(state IN ('pending', 'attempted')),
  available_at_ms INTEGER NOT NULL,
  attempted_at_ms INTEGER,
  PRIMARY KEY(run_id, run_version)
) STRICT;

CREATE TABLE orchestration_workers(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  role_name TEXT NOT NULL,
  planner INTEGER NOT NULL CHECK(planner IN (0, 1)),
  mutation_capability TEXT NOT NULL CHECK(mutation_capability IN ('read_only', 'mutating')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  state TEXT NOT NULL CHECK(state IN ('starting', 'active', 'completed', 'stopped', 'failed')),
  current_generation INTEGER NOT NULL CHECK(current_generation >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  exec_task_id TEXT CHECK(exec_task_id IS NULL OR length(exec_task_id) BETWEEN 1 AND 128)
) STRICT;
CREATE INDEX orchestration_workers_run_idx ON orchestration_workers(run_id);
CREATE INDEX orchestration_workers_task_idx
  ON orchestration_workers(exec_task_id) WHERE exec_task_id IS NOT NULL;

CREATE TABLE orchestration_worker_attempts(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  candidate_position INTEGER NOT NULL CHECK(candidate_position >= 0),
  interface_mode TEXT NOT NULL CHECK(interface_mode IN ('managed', 'terminal')),
  harness_id TEXT NOT NULL,
  model_id TEXT,
  child_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  terminal_slot_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('admitting', 'running', 'succeeded', 'failed', 'stopped')),
  failure_code TEXT,
  activity_state TEXT CHECK(activity_state IS NULL OR activity_state IN
    ('working', 'waiting_input', 'idle')),
  activity_at_ms INTEGER,
  may_have_mutated INTEGER NOT NULL CHECK(may_have_mutated IN (0, 1)),
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  model_effort TEXT CHECK(length(model_effort) BETWEEN 1 AND 64),
  PRIMARY KEY(worker_id, generation),
  CHECK((state IN ('succeeded', 'failed', 'stopped')) = (ended_at_ms IS NOT NULL))
) STRICT;
CREATE INDEX orchestration_worker_attempts_conversation_idx
  ON orchestration_worker_attempts(child_conversation_id)
  WHERE child_conversation_id IS NOT NULL;

CREATE TABLE orchestration_worker_observations(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  observed_at_ms INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('admitted', 'working', 'needs_parent', 'settled', 'unknown')),
  activity_text TEXT CHECK(activity_text IS NULL OR length(activity_text) <= 240),
  reason_code TEXT CHECK(reason_code IS NULL OR length(reason_code) <= 64),
  PRIMARY KEY(worker_id, generation, sequence)
) STRICT;

CREATE TABLE orchestration_plan_decisions(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  plan_id TEXT,
  decision TEXT NOT NULL CHECK(decision IN ('confirmed', 'skipped')),
  decided_by TEXT NOT NULL CHECK(decided_by IN ('parent', 'user')),
  decided_at_ms INTEGER NOT NULL,
  skip_reason TEXT,
  CHECK(decision <> 'confirmed' OR plan_id IS NOT NULL),
  CHECK(decision <> 'skipped' OR (skip_reason IS NOT NULL AND length(skip_reason) >= 8))
) STRICT;

CREATE TABLE orchestration_terminal_runtime_events(
  worker_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  event_id TEXT NOT NULL CHECK(length(event_id) BETWEEN 1 AND 256),
  turn_id TEXT NOT NULL CHECK(length(turn_id) BETWEEN 1 AND 256),
  event_type TEXT NOT NULL CHECK(event_type IN (
    'turn.started', 'content.delta', 'turn.aborted', 'runtime.error'
  )),
  event_json TEXT NOT NULL CHECK(length(event_json) BETWEEN 1 AND 1024),
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY(worker_id, generation, sequence),
  UNIQUE(worker_id, generation, event_id),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX orchestration_terminal_runtime_events_worker_turn_idx
  ON orchestration_terminal_runtime_events(worker_id, generation, turn_id, sequence);

CREATE TABLE orchestration_mailbox(
  entry_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  kind TEXT NOT NULL CHECK(kind IN ('started', 'progress', 'question', 'report', 'terminal')),
  payload_text TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 256),
  created_at_ms INTEGER NOT NULL,
  delivered_at_ms INTEGER,
  acknowledged_at_ms INTEGER,
  UNIQUE(worker_id, generation, idempotency_key),
  UNIQUE(worker_id, generation, sequence)
) STRICT;
CREATE INDEX orchestration_mailbox_worker_seq_idx
  ON orchestration_mailbox(worker_id, generation, sequence);

CREATE TABLE orchestration_idempotency(
  idempotency_key TEXT PRIMARY KEY CHECK(length(idempotency_key) BETWEEN 1 AND 256),
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE orchestration_queued_requests(
  queue_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  title TEXT NOT NULL,
  requested_agent_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at_ms INTEGER NOT NULL,
  exec_task_id TEXT CHECK(exec_task_id IS NULL OR length(exec_task_id) BETWEEN 1 AND 128)
) STRICT;
CREATE INDEX orchestration_queued_requests_drain_idx
  ON orchestration_queued_requests(created_at_ms);

CREATE TABLE orchestration_delegation_receipts(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  idempotency_key TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending', 'queued', 'started', 'refused', 'settled')),
  worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE SET NULL,
  queue_id TEXT,
  failure_code TEXT,
  failure_message TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX orchestration_delegation_receipts_user_key_idx
  ON orchestration_delegation_receipts(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX orchestration_delegation_receipts_run_idx
  ON orchestration_delegation_receipts(run_id, created_at_ms, id);
CREATE INDEX orchestration_delegation_receipts_queue_idx
  ON orchestration_delegation_receipts(queue_id) WHERE queue_id IS NOT NULL;

CREATE TABLE orchestration_parent_wakes(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  last_wake_at_ms INTEGER NOT NULL,
  pending_mail_at_last_wake INTEGER NOT NULL DEFAULT 0,
  window_started_at_ms INTEGER NOT NULL,
  wakes_in_window INTEGER NOT NULL DEFAULT 0,
  last_skip_reason TEXT,
  updated_at_ms INTEGER NOT NULL,
  stalled_workers_at_last_wake INTEGER NOT NULL DEFAULT 0,
  paused_at_ms INTEGER
) STRICT;

CREATE TABLE worktree_write_leases(
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  holder_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  holder_generation INTEGER NOT NULL CHECK(holder_generation >= 1),
  holder_kind TEXT NOT NULL CHECK(holder_kind IN ('managed', 'terminal')),
  fence INTEGER NOT NULL CHECK(fence >= 1),
  acquired_at_ms INTEGER NOT NULL
) STRICT;
"#;

const MIGRATION_V40: &str = r#"
CREATE UNIQUE INDEX runs_live_per_goal_idx
  ON runs(goal_id) WHERE phase <> 'settled';
CREATE UNIQUE INDEX runs_live_parent_idx
  ON runs(parent_conversation_id)
  WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL;
CREATE INDEX runs_board_idx
  ON runs(user_id, repository_id, phase, updated_at_ms);
CREATE INDEX runs_goal_idx ON runs(goal_id, attempt_no DESC);
PRAGMA optimize;
"#;

// V41 is evaluated against the live schema in `apply_migration`: a literal
// drop list would drift as soon as a loop-owned table is renamed or added.
const MIGRATION_V41: &str = "";

// Goal and Run projections are complete-state messages. This queue is not part
// of admission: it records work already decided locally and can lag forever
// without changing whether a Goal or Run exists.
const MIGRATION_V42: &str = r#"
-- V39 reset the prior Run family, so Goal snapshots before this migration did
-- not exist. Backfill the only recoverable snapshot for already-created Runs;
-- every later admission writes the current Goal version explicitly.
ALTER TABLE runs ADD COLUMN goal_version INTEGER NOT NULL DEFAULT 1 CHECK(goal_version > 0);
UPDATE runs
SET goal_version = (
  SELECT version FROM goals WHERE goals.id = runs.goal_id
);

CREATE TABLE goal_projection_outbox(
  target_kind TEXT NOT NULL CHECK(target_kind IN ('goal', 'run')),
  target_id TEXT NOT NULL,
  serial_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL CHECK(length(organization_id) > 0),
  goal_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(length(payload) BETWEEN 2 AND 65536),
  payload_version INTEGER NOT NULL CHECK(payload_version > 0),
  state TEXT NOT NULL CHECK(state IN ('pending', 'claimed', 'dead')),
  claimed_by TEXT,
  lease_until_ms INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
  not_before_ms INTEGER NOT NULL,
  last_reason_code TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY(target_kind, target_id),
  CHECK((state = 'claimed') = (claimed_by IS NOT NULL AND lease_until_ms IS NOT NULL)),
  CHECK(state <> 'dead' OR last_reason_code IS NOT NULL)
) STRICT;

CREATE INDEX goal_projection_outbox_claim_idx
  ON goal_projection_outbox(user_id, organization_id, state, not_before_ms);
CREATE INDEX goal_projection_outbox_serial_idx
  ON goal_projection_outbox(serial_key, state);
"#;

// Worker result delivery is deliberately separate from the parent mailbox.
// Mail is an at-least-once notification stream. A worker result needs a
// durable current revision so an early progress update cannot become the
// permanent parent-facing answer.
const MIGRATION_V43: &str = r#"
CREATE TABLE orchestration_worker_reports(
  report_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  state TEXT NOT NULL CHECK(state IN ('current', 'superseded')),
  source TEXT NOT NULL CHECK(source IN ('explicit', 'fallback')),
  kind TEXT NOT NULL CHECK(kind IN ('progress', 'final')),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 6000),
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 256),
  input_digest TEXT NOT NULL CHECK(length(input_digest) = 64),
  created_at_ms INTEGER NOT NULL,
  UNIQUE(worker_id, generation, revision),
  UNIQUE(worker_id, generation, request_id),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX orchestration_worker_reports_current_idx
  ON orchestration_worker_reports(worker_id, generation) WHERE state='current';
CREATE INDEX orchestration_worker_reports_current_read_idx
  ON orchestration_worker_reports(worker_id, generation, state, revision DESC);

CREATE TABLE orchestration_worker_delivery_outcomes(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  result_source TEXT NOT NULL CHECK(result_source IN ('explicit', 'fallback', 'terminal_receipt', 'none')),
  current_report_id TEXT REFERENCES orchestration_worker_reports(report_id) ON DELETE SET NULL,
  current_report_revision INTEGER,
  grant_outcome TEXT NOT NULL CHECK(grant_outcome IN ('never_connected', 'connected_unused', 'used')),
  reason TEXT,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY(worker_id, generation),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;

CREATE TABLE orchestration_worker_questions(
  question_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 256),
  input_digest TEXT NOT NULL CHECK(length(input_digest) = 64),
  question TEXT NOT NULL CHECK(length(question) BETWEEN 1 AND 2000),
  state TEXT NOT NULL CHECK(state IN ('pending', 'answering', 'answered', 'expired')),
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  answered_at_ms INTEGER,
  UNIQUE(worker_id, generation, request_id),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX orchestration_worker_questions_active_idx
  ON orchestration_worker_questions(worker_id, generation)
  WHERE state IN ('pending', 'answering');
CREATE INDEX orchestration_worker_questions_expiry_idx
  ON orchestration_worker_questions(state, expires_at_ms);
"#;

// A question answer is persisted before it is dispatched to the managed
// conversation. This lets a caller retry the same answer after a transient
// send failure without replacing the pending question or accepting a different
// answer under the same question identity.
const MIGRATION_V44: &str = r#"
ALTER TABLE orchestration_worker_questions ADD COLUMN answer_text TEXT;
ALTER TABLE orchestration_worker_questions ADD COLUMN answer_digest TEXT;
"#;

// Local MCP configuration remains executable-only metadata. Secret values stay
// in the daemon-owned Keychain namespace and never appear in these tables.
const MIGRATION_V45: &str = r#"
CREATE TABLE mcp_integrations(
  integration_id TEXT PRIMARY KEY CHECK(length(integration_id) BETWEEN 1 AND 128),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transport TEXT NOT NULL CHECK(transport='stdio'),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  display_name_key TEXT NOT NULL CHECK(length(display_name_key) BETWEEN 1 AND 480),
  executable_path TEXT NOT NULL CHECK(length(executable_path) BETWEEN 1 AND 4096),
  arguments_json TEXT NOT NULL CHECK(length(arguments_json) <= 65536),
  delivery_json TEXT NOT NULL CHECK(length(delivery_json) <= 1024),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  deleted_at_ms INTEGER,
  UNIQUE(integration_id,user_id)
) STRICT;
CREATE UNIQUE INDEX mcp_integrations_live_name_idx
  ON mcp_integrations(user_id,display_name_key) WHERE deleted_at_ms IS NULL;
CREATE INDEX mcp_integrations_live_page_idx
  ON mcp_integrations(user_id,updated_at_ms DESC,integration_id DESC)
  WHERE deleted_at_ms IS NULL;
CREATE INDEX mcp_integrations_live_search_idx
  ON mcp_integrations(user_id,display_name_key,integration_id)
  WHERE deleted_at_ms IS NULL;

CREATE TABLE mcp_integration_secret_metadata(
  secret_ref_id TEXT PRIMARY KEY CHECK(length(secret_ref_id) BETWEEN 1 AND 256),
  integration_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  environment_name TEXT NOT NULL CHECK(length(environment_name) BETWEEN 1 AND 128),
  configured INTEGER NOT NULL CHECK(configured IN (0,1)),
  pending_cleanup INTEGER NOT NULL CHECK(pending_cleanup IN (0,1)),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK(NOT(configured=1 AND pending_cleanup=1)),
  FOREIGN KEY(integration_id,user_id)
    REFERENCES mcp_integrations(integration_id,user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX mcp_integration_secret_active_idx
  ON mcp_integration_secret_metadata(integration_id,configured,pending_cleanup);
CREATE INDEX mcp_integration_secret_cleanup_idx
  ON mcp_integration_secret_metadata(user_id,pending_cleanup,updated_at_ms,secret_ref_id);

CREATE TABLE mcp_integration_test_results(
  integration_id TEXT PRIMARY KEY REFERENCES mcp_integrations(integration_id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK(outcome IN ('passed','failed')),
  message TEXT CHECK(message IS NULL OR length(message) <= 512),
  tested_at_ms INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0)
) STRICT;

CREATE TABLE mcp_delivery_settings(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision >= 1),
  updated_at_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE mcp_delivery_audit(
  audit_id TEXT PRIMARY KEY CHECK(length(audit_id) BETWEEN 1 AND 128),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL CHECK(length(actor_id) BETWEEN 1 AND 256),
  previous_enabled INTEGER NOT NULL CHECK(previous_enabled IN (0,1)),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  occurred_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX mcp_delivery_audit_page_idx
  ON mcp_delivery_audit(user_id,occurred_at_ms DESC,audit_id DESC);
"#;

// Global cleanup is daemon-owned background work, so this index starts with
// the predicate instead of an owner id. V45 remains immutable for deployed
// databases; this additive migration keeps each cleanup batch bounded.
const MIGRATION_V46: &str = r#"
CREATE INDEX mcp_integration_secret_cleanup_global_idx
  ON mcp_integration_secret_metadata(updated_at_ms,secret_ref_id)
  WHERE pending_cleanup=1;
"#;

// Keychain and SQLite cannot share a transaction. Record every prospective
// Keychain value before writing it so a crash or a failed registry save leaves
// a durable cleanup obligation. A claimed row is deliberately not usable by a
// registry save, preventing a late cleanup from deleting an active value.
const MIGRATION_V47: &str = r#"
CREATE TABLE mcp_secret_write_intents(
  secret_ref_id TEXT PRIMARY KEY CHECK(length(secret_ref_id) BETWEEN 1 AND 256),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('staged','claimed')),
  cleanup_after_ms INTEGER NOT NULL,
  cleanup_claim_id TEXT,
  cleanup_claimed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK(
    (state='staged' AND cleanup_claim_id IS NULL AND cleanup_claimed_at_ms IS NULL)
    OR
    (state='claimed' AND cleanup_claim_id IS NOT NULL AND cleanup_claimed_at_ms IS NOT NULL)
  )
) STRICT;
CREATE INDEX mcp_secret_write_intents_due_idx
  ON mcp_secret_write_intents(state,cleanup_after_ms,secret_ref_id);
CREATE INDEX mcp_secret_write_intents_claim_idx
  ON mcp_secret_write_intents(state,cleanup_claimed_at_ms,secret_ref_id)
  WHERE state='claimed';
"#;

// Preserve worker reports written before V43 moved parent-facing results out
// of the mailbox. The latest report stays current and earlier reports remain
// durable history, so an upgrade never makes an existing settled card blank.
// This migration is deliberately additive: V43-V47 stay frozen for databases
// that have already recorded them.
const MIGRATION_V48: &str = r#"
INSERT INTO orchestration_worker_reports(
  report_id,worker_id,generation,revision,state,source,kind,summary,
  artifacts_json,request_id,input_digest,created_at_ms
)
SELECT
  'legacy_mailbox_' || box.entry_id,
  box.worker_id,
  box.generation,
  box.sequence,
  CASE WHEN EXISTS(
    SELECT 1 FROM orchestration_mailbox AS later
    WHERE later.worker_id=box.worker_id
      AND later.generation=box.generation
      AND later.kind='report'
      AND later.sequence>box.sequence
  ) THEN 'superseded' ELSE 'current' END,
  'explicit',
  'final',
  CASE WHEN length(trim(box.payload_text))=0
       THEN 'Worker reported no details.'
       ELSE substr(box.payload_text,1,6000) END,
  '[]',
  'legacy_mailbox:' || box.entry_id,
  lower(hex(zeroblob(32))),
  box.created_at_ms
FROM orchestration_mailbox AS box
WHERE box.kind='report';

INSERT INTO orchestration_worker_delivery_outcomes(
  worker_id,generation,result_source,current_report_id,current_report_revision,
  grant_outcome,reason,updated_at_ms
)
SELECT
  report.worker_id,
  report.generation,
  'explicit',
  report.report_id,
  report.revision,
  'never_connected',
  NULL,
  report.created_at_ms
FROM orchestration_worker_reports AS report
WHERE report.state='current';

"#;

// A parent can explicitly end a worker whose answer delivery outcome became
// unknown after a crash.  `cancelled` is intentionally distinct from
// `expired`: the former records a person's decision, while the latter records
// that the configured answer deadline elapsed.  SQLite cannot widen a CHECK
// constraint in place, so rebuild this small, keyed table without altering
// question identity or answer data.
const MIGRATION_V49: &str = r#"
CREATE TABLE orchestration_worker_questions_v49(
  question_id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 256),
  input_digest TEXT NOT NULL CHECK(length(input_digest) = 64),
  question TEXT NOT NULL CHECK(length(question) BETWEEN 1 AND 2000),
  state TEXT NOT NULL CHECK(state IN ('pending', 'answering', 'answered', 'expired', 'cancelled')),
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  answered_at_ms INTEGER,
  answer_text TEXT,
  answer_digest TEXT,
  UNIQUE(worker_id, generation, request_id),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;

INSERT INTO orchestration_worker_questions_v49(
  question_id,worker_id,generation,request_id,input_digest,question,state,
  created_at_ms,expires_at_ms,answered_at_ms,answer_text,answer_digest
)
SELECT question_id,worker_id,generation,request_id,input_digest,question,state,
       created_at_ms,expires_at_ms,answered_at_ms,answer_text,answer_digest
FROM orchestration_worker_questions;

DROP TABLE orchestration_worker_questions;
ALTER TABLE orchestration_worker_questions_v49 RENAME TO orchestration_worker_questions;
CREATE UNIQUE INDEX orchestration_worker_questions_active_idx
  ON orchestration_worker_questions(worker_id, generation)
  WHERE state IN ('pending', 'answering');
CREATE INDEX orchestration_worker_questions_expiry_idx
  ON orchestration_worker_questions(state, expires_at_ms);
"#;

// `grant_outcome` described an MCP delivery path that was never connected to
// a production call site.  Keeping a metric that can only say
// `never_connected` is worse than no metric because it looks like evidence.
// Rebuild this compact outcome table without that unusable field.
const MIGRATION_V50: &str = r#"
CREATE TABLE orchestration_worker_delivery_outcomes_v50(
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  result_source TEXT NOT NULL CHECK(result_source IN ('explicit', 'fallback', 'terminal_receipt', 'none')),
  current_report_id TEXT REFERENCES orchestration_worker_reports(report_id) ON DELETE SET NULL,
  current_report_revision INTEGER,
  reason TEXT,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY(worker_id, generation),
  FOREIGN KEY(worker_id, generation)
    REFERENCES orchestration_worker_attempts(worker_id, generation) ON DELETE CASCADE
) STRICT;

INSERT INTO orchestration_worker_delivery_outcomes_v50(
  worker_id,generation,result_source,current_report_id,current_report_revision,reason,updated_at_ms
)
SELECT worker_id,generation,result_source,current_report_id,current_report_revision,reason,updated_at_ms
FROM orchestration_worker_delivery_outcomes;

DROP TABLE orchestration_worker_delivery_outcomes;
ALTER TABLE orchestration_worker_delivery_outcomes_v50
  RENAME TO orchestration_worker_delivery_outcomes;
"#;

// The file control plane needs a durable tree rather than an in-memory
// approximation.  The nullable parent is reserved for the one control root
// allocated for a conversation.  Existing flat workers remain valid legacy
// rows: their role defaults to `worker` and they have no invented parent.
//
// Request receipts deliberately store the complete daemon reply.  The daemon
// checks this table before dispatching an outbox request, so a repeated file
// receives the original answer instead of applying its effect twice.
const MIGRATION_V51: &str = r#"
ALTER TABLE orchestration_workers
  ADD COLUMN parent_worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE RESTRICT;
ALTER TABLE orchestration_workers
  ADD COLUMN role TEXT NOT NULL DEFAULT 'worker'
    CHECK(role IN ('orchestrator', 'worker'));
ALTER TABLE orchestration_workers
  ADD COLUMN status_state TEXT
    CHECK(status_state IS NULL OR status_state IN (
      'starting','queued','working','needs_parent','quiet','ready','stopped','failed'
    ));
ALTER TABLE orchestration_workers
  ADD COLUMN status_headline TEXT
    CHECK(status_headline IS NULL OR length(status_headline) BETWEEN 1 AND 240);
ALTER TABLE orchestration_workers
  ADD COLUMN status_updated_at_ms INTEGER;
ALTER TABLE orchestration_queued_requests
  ADD COLUMN parent_worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE RESTRICT;
ALTER TABLE orchestration_queued_requests
  ADD COLUMN tree_role TEXT
    CHECK(tree_role IS NULL OR tree_role IN ('orchestrator', 'worker'));

CREATE INDEX orchestration_workers_run_parent_idx
  ON orchestration_workers(run_id, parent_worker_id, created_at_ms);
CREATE INDEX orchestration_queued_requests_parent_idx
  ON orchestration_queued_requests(parent_worker_id, created_at_ms)
  WHERE parent_worker_id IS NOT NULL;
CREATE UNIQUE INDEX orchestration_workers_one_control_root_idx
  ON orchestration_workers(run_id)
  WHERE parent_worker_id IS NULL AND role='orchestrator';

CREATE TABLE orchestration_processed_requests(
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 1 AND 256),
  reply_json TEXT NOT NULL CHECK(length(reply_json) BETWEEN 1 AND 65536),
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY(run_id, worker_id, request_id)
) STRICT;

-- Wakes for child mailboxes are scoped by the direct parent.  The original
-- run-level wake table remains the compatibility path for flat historical
-- runs; recursive dispatch uses this table exclusively.
CREATE TABLE orchestration_parent_worker_wakes(
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  parent_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  last_wake_at_ms INTEGER NOT NULL,
  pending_mail_at_last_wake INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY(run_id, parent_worker_id)
) STRICT;
"#;

// Stops must survive a process exit.  The header is the user-visible command;
// its immutable target rows are the exact attempts that were active when the
// command was accepted.  A partial unique index makes repeated delivery of one
// stop request idempotent without preventing a later, fresh attempt.
const MIGRATION_V52: &str = r#"
CREATE TABLE orchestration_stop_operations(
  operation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  target_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  target_generation INTEGER NOT NULL CHECK(target_generation >= 1),
  scope TEXT NOT NULL CHECK(scope IN ('worker','branch','run')),
  cause TEXT NOT NULL CHECK(cause IN ('user_stopped','coordinator_terminal')),
  state TEXT NOT NULL CHECK(state IN ('pending','completed')),
  target_count INTEGER NOT NULL CHECK(target_count >= 1),
  created_at_ms INTEGER NOT NULL,
  completed_at_ms INTEGER
) STRICT;

CREATE UNIQUE INDEX orchestration_stop_operations_pending_target_idx
  ON orchestration_stop_operations(run_id,target_worker_id,target_generation)
  WHERE state='pending';

CREATE TABLE orchestration_stop_operation_targets(
  operation_id TEXT NOT NULL REFERENCES orchestration_stop_operations(operation_id) ON DELETE CASCADE,
  worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL CHECK(generation >= 1),
  may_have_mutated INTEGER NOT NULL CHECK(may_have_mutated IN (0,1)),
  PRIMARY KEY(operation_id,worker_id,generation)
) STRICT;

CREATE INDEX orchestration_stop_operation_targets_worker_idx
  ON orchestration_stop_operation_targets(worker_id,generation);
"#;

// Built-in MCP delivery and storage are permanently retired. Users configure
// MCP tools natively in their agent CLI or environment. Drop the dead MCP tables.
const MIGRATION_V53: &str = r#"
DROP TABLE IF EXISTS mcp_secret_write_intents;
DROP TABLE IF EXISTS mcp_delivery_audit;
DROP TABLE IF EXISTS mcp_delivery_settings;
DROP TABLE IF EXISTS mcp_integration_test_results;
DROP TABLE IF EXISTS mcp_integration_secret_metadata;
DROP TABLE IF EXISTS mcp_integrations;
"#;

// An interactive terminal agent is a first-class board actor, but it is not a
// managed orchestration worker: no delegation budget, no write lease, no
// mailbox. It needs only a durable mapping from its Run to the terminal slot
// that hosts it and the harness that resolved its icon and idle marker. This
// table is that mapping and nothing more; the Goal and Run stay in the same
// canonical tables every other board card is projected from.
const MIGRATION_V54: &str = r#"
CREATE TABLE terminal_runs(
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  terminal_slot_id TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX terminal_runs_slot_idx
  ON terminal_runs(thread_id, terminal_slot_id);
"#;

// Retire the standalone Plan product while preserving the generic Goal, Run,
// board, and delegation model. SQLite cannot drop constrained columns in place,
// so these copies keep every generic record and its lifecycle values while
// deliberately omitting the Plan-owned attachment and task-link fields.
const MIGRATION_V55: &str = r#"
CREATE TABLE goals_v55(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL DEFAULT '',
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  objective TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK(origin IN ('chat', 'plan', 'schedule')),
  schedule_json TEXT,
  schedule_state TEXT CHECK(schedule_state IN ('enabled', 'paused')),
  schedule_max_run_seconds INTEGER
    CHECK(schedule_max_run_seconds BETWEEN 60 AND 2592000),
  next_due_at_ms INTEGER,
  schedule_cursor_ms INTEGER,
  priority TEXT NOT NULL DEFAULT 'none'
    CHECK(priority IN ('none', 'low', 'medium', 'high', 'urgent')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  archived_at_ms INTEGER,
  UNIQUE(user_id, repository_id, slug),
  UNIQUE(repository_id, key),
  CHECK((schedule_json IS NULL) = (schedule_state IS NULL)),
  CHECK(schedule_json IS NULL OR schedule_max_run_seconds IS NOT NULL)
) STRICT;
INSERT INTO goals_v55(
  id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,
  schedule_cursor_ms,priority,version,created_at_ms,updated_at_ms,archived_at_ms
)
SELECT
  id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
  schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,
  schedule_cursor_ms,priority,version,created_at_ms,updated_at_ms,archived_at_ms
FROM goals;
DROP TABLE goals;
ALTER TABLE goals_v55 RENAME TO goals;

CREATE TABLE runs_v55(
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL CHECK(attempt_no > 0),
  trigger TEXT NOT NULL CHECK(trigger IN ('chat', 'plan', 'schedule', 'manual')),
  activation_key TEXT UNIQUE,
  scheduled_for_ms INTEGER,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  reseat_count INTEGER NOT NULL DEFAULT 0 CHECK(reseat_count >= 0),
  phase TEXT NOT NULL CHECK(phase IN (
    'planning', 'preparing', 'running', 'needs_human', 'review', 'settled'
  )),
  outcome TEXT CHECK(outcome IN (
    'succeeded', 'failed', 'stopped', 'time_limit_exceeded'
  )),
  brief_snapshot TEXT NOT NULL,
  max_run_seconds INTEGER NOT NULL CHECK(max_run_seconds BETWEEN 60 AND 2592000),
  report_timestamp_ms INTEGER NOT NULL,
  deadline_at_ms INTEGER,
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  acknowledged_at_ms INTEGER,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  goal_version INTEGER NOT NULL DEFAULT 1 CHECK(goal_version > 0),
  CHECK((phase = 'settled') = (outcome IS NOT NULL)),
  UNIQUE(goal_id, attempt_no)
) STRICT;
INSERT INTO runs_v55(
  id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,
  activation_key,scheduled_for_ms,thread_id,parent_conversation_id,reseat_count,
  phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,deadline_at_ms,
  started_at_ms,ended_at_ms,acknowledged_at_ms,version,created_at_ms,updated_at_ms,goal_version
)
SELECT
  id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,
  activation_key,scheduled_for_ms,thread_id,parent_conversation_id,reseat_count,
  phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,deadline_at_ms,
  started_at_ms,ended_at_ms,acknowledged_at_ms,version,created_at_ms,updated_at_ms,goal_version
FROM runs;
DROP TABLE runs;
ALTER TABLE runs_v55 RENAME TO runs;
CREATE UNIQUE INDEX runs_live_per_goal_idx ON runs(goal_id) WHERE phase <> 'settled';
CREATE UNIQUE INDEX runs_live_parent_idx ON runs(parent_conversation_id)
  WHERE phase <> 'settled' AND parent_conversation_id IS NOT NULL;
CREATE INDEX runs_board_idx ON runs(user_id, repository_id, phase, updated_at_ms);
CREATE INDEX runs_goal_idx ON runs(goal_id, attempt_no DESC);

CREATE TABLE orchestration_workers_v55(
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  role_name TEXT NOT NULL,
  planner INTEGER NOT NULL CHECK(planner IN (0, 1)),
  mutation_capability TEXT NOT NULL CHECK(mutation_capability IN ('read_only', 'mutating')),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  state TEXT NOT NULL CHECK(state IN ('starting', 'active', 'completed', 'stopped', 'failed')),
  current_generation INTEGER NOT NULL CHECK(current_generation >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  parent_worker_id TEXT REFERENCES orchestration_workers_v55(id) ON DELETE RESTRICT,
  role TEXT NOT NULL DEFAULT 'worker' CHECK(role IN ('orchestrator', 'worker')),
  status_state TEXT CHECK(status_state IS NULL OR status_state IN (
    'starting','queued','working','needs_parent','quiet','ready','stopped','failed'
  )),
  status_headline TEXT CHECK(status_headline IS NULL OR length(status_headline) BETWEEN 1 AND 240),
  status_updated_at_ms INTEGER
) STRICT;
INSERT INTO orchestration_workers_v55(
  id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
  current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,status_state,
  status_headline,status_updated_at_ms
)
SELECT
  id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
  current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,status_state,
  status_headline,status_updated_at_ms
FROM orchestration_workers;
DROP TABLE orchestration_workers;
ALTER TABLE orchestration_workers_v55 RENAME TO orchestration_workers;
CREATE INDEX orchestration_workers_run_idx ON orchestration_workers(run_id);
CREATE INDEX orchestration_workers_run_parent_idx
  ON orchestration_workers(run_id, parent_worker_id, created_at_ms);
CREATE UNIQUE INDEX orchestration_workers_one_control_root_idx
  ON orchestration_workers(run_id) WHERE parent_worker_id IS NULL AND role='orchestrator';

CREATE TABLE orchestration_queued_requests_v55(
  queue_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  parent_conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  task TEXT NOT NULL CHECK(length(task) BETWEEN 1 AND 16384),
  title TEXT NOT NULL,
  requested_agent_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at_ms INTEGER NOT NULL,
  parent_worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE RESTRICT,
  tree_role TEXT CHECK(tree_role IS NULL OR tree_role IN ('orchestrator', 'worker'))
) STRICT;
INSERT INTO orchestration_queued_requests_v55(
  queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,
  requested_agent_id,idempotency_key,created_at_ms,parent_worker_id,tree_role
)
SELECT
  queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,
  requested_agent_id,idempotency_key,created_at_ms,parent_worker_id,tree_role
FROM orchestration_queued_requests;
DROP TABLE orchestration_queued_requests;
ALTER TABLE orchestration_queued_requests_v55 RENAME TO orchestration_queued_requests;
CREATE INDEX orchestration_queued_requests_drain_idx
  ON orchestration_queued_requests(created_at_ms);
CREATE INDEX orchestration_queued_requests_parent_idx
  ON orchestration_queued_requests(parent_worker_id, created_at_ms)
  WHERE parent_worker_id IS NOT NULL;

CREATE TABLE review_batch_operations_v55(
  operation_id TEXT PRIMARY KEY,
  requested_batch_id TEXT NOT NULL CHECK(length(requested_batch_id) > 0),
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK(scope = 'workspace'),
  scope_id TEXT NOT NULL CHECK(length(scope_id) > 0),
  request_hash TEXT NOT NULL CHECK(length(request_hash) > 0),
  phase TEXT NOT NULL CHECK(phase IN ('requested', 'preparing', 'admitted', 'failed')),
  reason_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  CHECK((phase IN ('admitted', 'failed')) = (completed_at IS NOT NULL)),
  CHECK((reason_code IS NOT NULL) <= (phase = 'failed'))
) STRICT;
INSERT INTO review_batch_operations_v55(
  operation_id,requested_batch_id,user_id,scope,scope_id,request_hash,phase,
  reason_code,created_at,completed_at
)
SELECT
  operation_id,requested_batch_id,user_id,scope,scope_id,request_hash,phase,
  reason_code,created_at,completed_at
FROM review_batch_operations
WHERE scope='workspace';
DROP TABLE review_batch_operations;
ALTER TABLE review_batch_operations_v55 RENAME TO review_batch_operations;
CREATE INDEX review_batch_operations_user_idx
  ON review_batch_operations(user_id, phase, created_at);
CREATE INDEX review_batch_operations_batch_idx
  ON review_batch_operations(requested_batch_id);
CREATE UNIQUE INDEX review_batch_operations_requested_batch_unique
  ON review_batch_operations(requested_batch_id);

CREATE TABLE review_run_operations_v55(
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL CHECK(length(batch_id) > 0),
  user_id TEXT NOT NULL REFERENCES users(id),
  scope TEXT NOT NULL CHECK(scope = 'workspace'),
  scope_id TEXT NOT NULL CHECK(length(scope_id) > 0),
  reviewer_order INTEGER NOT NULL CHECK(reviewer_order BETWEEN 0 AND 2),
  output_path_relative TEXT NOT NULL CHECK(length(output_path_relative) > 0),
  process_epoch TEXT NOT NULL CHECK(length(process_epoch) > 0),
  terminal_delivery_pending INTEGER NOT NULL DEFAULT 0 CHECK(terminal_delivery_pending IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO review_run_operations_v55(
  run_id,batch_id,user_id,scope,scope_id,reviewer_order,output_path_relative,
  process_epoch,terminal_delivery_pending,created_at
)
SELECT
  run_id,batch_id,user_id,scope,scope_id,reviewer_order,output_path_relative,
  process_epoch,terminal_delivery_pending,created_at
FROM review_run_operations
WHERE scope='workspace';
DROP TABLE review_run_operations;
ALTER TABLE review_run_operations_v55 RENAME TO review_run_operations;
CREATE INDEX review_run_operations_batch_idx ON review_run_operations(batch_id);
CREATE INDEX review_run_operations_epoch_idx
  ON review_run_operations(user_id, process_epoch);

DROP TABLE IF EXISTS orchestration_plan_decisions;
DROP TABLE IF EXISTS local_plan_revisions;
DROP TABLE IF EXISTS plan_drafts;
DROP TABLE IF EXISTS plan_implementation_worktrees;
DROP TABLE IF EXISTS plan_worktree_bindings;
DROP TABLE IF EXISTS legacy_plan_scopes_v18;
"#;

const MIGRATION_V56: &str = r#"
CREATE TABLE memory_ingest_outbox(
  id TEXT PRIMARY KEY,
  harness_id TEXT NOT NULL,
  native_session_id TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  enqueued_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX memory_ingest_outbox_pending_idx
  ON memory_ingest_outbox(status, enqueued_at ASC);
"#;

// V56 shipped without a project column and is already applied on existing
// databases. Editing it in place left them with an outbox the writer could not
// insert into, which refused every harness event. The column arrives here.
const MIGRATION_V57: &str = r#"
ALTER TABLE memory_ingest_outbox ADD COLUMN project_id TEXT;
"#;

// The committed plan folder a Goal owns, `<key>-<slug>`, reserved the first
// time Plan mode provisions it. Plans are matched to their Goal by this exact
// name, never by key, because a key is only unique on one machine.
const MIGRATION_V58: &str = r#"
ALTER TABLE goals ADD COLUMN plan_folder TEXT
  CHECK(plan_folder IS NULL OR length(plan_folder) BETWEEN 6 AND 54);
"#;

// Goals and Runs are no longer uploaded to the cloud. Plans travel with the
// repository, so the queue of pending uploads has no reader and is dropped.
const MIGRATION_V59: &str = r#"
DROP TABLE IF EXISTS goal_projection_outbox;
"#;

// The multi-reviewer system is retired. A review is now an ordinary chat that
// writes a report file under `.exec/reviews/`, so these tables have no reader
// or writer. Children drop before their parents.
const MIGRATION_V60: &str = r#"
DROP TABLE IF EXISTS workspace_review_comments;
DROP TABLE IF EXISTS workspace_review_runs;
DROP TABLE IF EXISTS workspace_review_cleanup_operations;
DROP TABLE IF EXISTS workspace_review_batches;
DROP TABLE IF EXISTS review_run_operations;
DROP TABLE IF EXISTS review_batch_operations;
DROP TABLE IF EXISTS review_provider_consent;
"#;

const V39_VERSION: i64 = 39;
const V41_VERSION: i64 = 41;

fn apply_migration(
    transaction: &rusqlite::Transaction<'_>,
    migration: &Migration,
) -> Result<(), rusqlite::Error> {
    match migration.version {
        V39_VERSION => {
            for table in v39_drop_table_names(transaction)? {
                transaction.execute_batch(&format!("DROP TABLE {};", quote_identifier(&table)))?;
            }
        }
        V41_VERSION => {
            for statement in v41_drop_statements(transaction)? {
                transaction.execute_batch(&statement)?;
            }
        }
        _ => {}
    }
    transaction.execute_batch(migration.sql)
}

#[cfg(test)]
#[path = "migrations_v39_tests.rs"]
mod v39_tests;
#[cfg(test)]
#[path = "migrations_v40_tests.rs"]
mod v40_tests;
#[cfg(test)]
#[path = "migrations_v41_tests.rs"]
mod v41_tests;
#[cfg(test)]
#[path = "migrations_v61_tests.rs"]
mod v61_tests;
#[cfg(test)]
#[path = "migrations_v62_tests.rs"]
mod v62_tests;
#[cfg(test)]
#[path = "migrations_v63_tests.rs"]
mod v63_tests;
#[cfg(test)]
#[path = "migrations_v64_tests.rs"]
mod v64_tests;
#[cfg(test)]
#[path = "migrations_v65_tests.rs"]
mod v65_tests;
#[cfg(test)]
#[path = "migrations_v66_inventory_tests.rs"]
mod v66_inventory_tests;
#[cfg(test)]
#[path = "migrations_v66_tests.rs"]
mod v66_tests;
#[cfg(test)]
#[path = "migrations_v67_tests.rs"]
mod v67_tests;
#[cfg(test)]
#[path = "migrations_v68_tests.rs"]
mod v68_tests;
#[cfg(test)]
#[path = "migrations_v69_tests.rs"]
mod v69_tests;
#[cfg(test)]
#[path = "migrations_v70_tests.rs"]
mod v70_tests;
#[cfg(test)]
#[path = "migrations_v72_tests.rs"]
mod v72_tests;
#[cfg(test)]
#[path = "migrations_v73_tests.rs"]
mod v73_tests;
#[cfg(test)]
#[path = "migrations_v74_tests.rs"]
mod v74_tests;
#[cfg(test)]
#[path = "migrations_v75_tests.rs"]
mod v75_tests;
#[cfg(test)]
#[path = "migrations_v76_tests.rs"]
mod v76_tests;

/// Compute the reset set from the live V38 schema. The named plan bindings and
/// in-flight lease are part of the rule; only the orchestration prefix matches
/// a family of future tables.
fn v39_drop_table_names(
    transaction: &rusqlite::Transaction<'_>,
) -> Result<Vec<String>, rusqlite::Error> {
    let mut statement = transaction.prepare(
        r#"SELECT name
           FROM sqlite_master
           WHERE type = 'table'
             AND (
               (name LIKE 'orchestration\_%' ESCAPE '\'
                AND name <> 'orchestration_skill_installations')
               OR name IN (
                 'legacy_plan_scopes_v18',
                 'plan_implementation_worktrees',
                 'plan_worktree_bindings',
                 'worktree_write_leases'
               )
             )
           ORDER BY name"#,
    )?;
    let names = statement
        .query_map([], |row| row.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    Ok(names)
}

/// Compute the M3 removal set from the schema being upgraded. This stays a
/// family rule so V41 removes every loop-owned table without a second list to
/// maintain.
fn v41_drop_table_names(
    transaction: &rusqlite::Transaction<'_>,
) -> Result<Vec<String>, rusqlite::Error> {
    let mut statement = transaction.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'loop%' ORDER BY name",
    )?;
    let names = statement
        .query_map([], |row| row.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    Ok(names)
}

/// The exact statements V41 will execute. Keeping this representation separate
/// from execution makes the rule-derived migration auditable and fingerprintable
/// without replacing the family rule with a hardcoded table list.
fn v41_drop_statements(
    transaction: &rusqlite::Transaction<'_>,
) -> Result<Vec<String>, rusqlite::Error> {
    Ok(v41_drop_table_names(transaction)?
        .into_iter()
        .map(|table| format!("DROP TABLE {};", quote_identifier(&table)))
        .collect())
}

fn quote_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

struct Migration {
    version: i64,
    sql: &'static str,
    suspends_foreign_keys: bool,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        sql: MIGRATION_V1,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 2,
        sql: MIGRATION_V2,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 3,
        sql: MIGRATION_V3,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 4,
        sql: MIGRATION_V4,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 5,
        sql: MIGRATION_V5,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 6,
        sql: MIGRATION_V6,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 7,
        sql: MIGRATION_V7,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 8,
        sql: MIGRATION_V8,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 9,
        sql: MIGRATION_V9,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 10,
        sql: MIGRATION_V10,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 11,
        sql: MIGRATION_V11,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 12,
        sql: MIGRATION_V12,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 13,
        sql: MIGRATION_V13,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 14,
        sql: MIGRATION_V14,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 15,
        sql: MIGRATION_V15,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 16,
        sql: MIGRATION_V16,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 17,
        sql: MIGRATION_V17,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 18,
        sql: MIGRATION_V18,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 19,
        sql: MIGRATION_V19,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 20,
        sql: MIGRATION_V20,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 21,
        sql: MIGRATION_V21,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 22,
        sql: MIGRATION_V22,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 23,
        sql: MIGRATION_V23,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 24,
        sql: MIGRATION_V24,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 25,
        sql: MIGRATION_V25,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 26,
        sql: MIGRATION_V26,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 27,
        sql: MIGRATION_V27,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 28,
        sql: MIGRATION_V28,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 29,
        sql: MIGRATION_V29,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 30,
        sql: MIGRATION_V30,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 31,
        sql: MIGRATION_V31,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 32,
        sql: MIGRATION_V32,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 33,
        sql: MIGRATION_V33,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 34,
        sql: MIGRATION_V34,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 35,
        sql: MIGRATION_V35,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 36,
        sql: MIGRATION_V36,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 37,
        sql: MIGRATION_V37,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 38,
        sql: MIGRATION_V38,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 39,
        sql: MIGRATION_V39,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 40,
        sql: MIGRATION_V40,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 41,
        sql: MIGRATION_V41,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 42,
        sql: MIGRATION_V42,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 43,
        sql: MIGRATION_V43,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 44,
        sql: MIGRATION_V44,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 45,
        sql: MIGRATION_V45,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 46,
        sql: MIGRATION_V46,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 47,
        sql: MIGRATION_V47,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 48,
        sql: MIGRATION_V48,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 49,
        sql: MIGRATION_V49,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 50,
        sql: MIGRATION_V50,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 51,
        sql: MIGRATION_V51,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 52,
        sql: MIGRATION_V52,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 53,
        sql: MIGRATION_V53,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 54,
        sql: MIGRATION_V54,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 55,
        sql: MIGRATION_V55,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 56,
        sql: MIGRATION_V56,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 57,
        sql: MIGRATION_V57,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 58,
        sql: MIGRATION_V58,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 59,
        sql: MIGRATION_V59,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 60,
        sql: MIGRATION_V60,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 61,
        sql: super::migration_sql::v61::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 62,
        sql: super::migration_sql::v62::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 63,
        sql: super::migration_sql::v63::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 64,
        sql: super::migration_sql::v64::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 65,
        sql: super::migration_sql::v65::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 66,
        sql: super::migration_sql::v66::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 67,
        sql: super::migration_sql::v67::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 68,
        sql: super::migration_sql::v68::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 69,
        sql: super::migration_sql::v69::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 70,
        sql: super::migration_sql::v70::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 71,
        sql: super::migration_sql::v71::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 72,
        sql: super::migration_sql::v72::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 73,
        sql: super::migration_sql::v73::SQL,
        suspends_foreign_keys: false,
    },
    Migration {
        version: 74,
        sql: super::migration_sql::v74::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 75,
        sql: super::migration_sql::v75::SQL,
        suspends_foreign_keys: true,
    },
    Migration {
        version: 76,
        sql: super::migration_sql::v76::SQL,
        suspends_foreign_keys: false,
    },
];

/// The schema version a freshly opened database converges on.
pub fn latest_version() -> i64 {
    MIGRATIONS
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}

const LEDGER_TABLE: &str = "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);";

/// Why a database could not be brought to the current schema.
#[derive(Debug)]
pub enum MigrationError {
    Database(rusqlite::Error),
    /// The recorded versions are not a contiguous history this build owns.
    /// Since this development baseline deliberately has no legacy compatibility
    /// path, callers must reset an old local database rather than risking a
    /// partial or fabricated upgrade.
    InconsistentHistory {
        applied: Vec<i64>,
        latest_known: i64,
    },
}

#[derive(Debug)]
pub enum MigrationPreflightError {
    Database(MigrationError),
    Corrupt,
    InsufficientSpace { required: u64, available: u64 },
    Io(std::io::Error),
}

/// Observable startup phases for an existing local database upgrade.
///
/// These names are intentionally user-meaningful rather than SQLite-specific.
/// The startup window polls the current phase while the database connection
/// remains exclusively owned by its blocking migration thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MigrationPhase {
    CheckingSpace,
    CheckingConversations,
    UpdatingConversations,
    VerifyingUpdate,
}

pub type MigrationProgress = Arc<dyn Fn(MigrationPhase) + Send + Sync>;

#[derive(Clone)]
pub struct MigrationControl {
    cancelled: Arc<AtomicBool>,
    progress: MigrationProgress,
}

impl MigrationControl {
    pub fn new(cancelled: Arc<AtomicBool>, progress: MigrationProgress) -> Self {
        Self {
            cancelled,
            progress,
        }
    }

    fn phase(&self, phase: MigrationPhase) {
        (self.progress)(phase);
    }

    fn install_interrupt_handler(&self, connection: &Connection) {
        let cancelled = self.cancelled.clone();
        connection.progress_handler(1_000, Some(move || cancelled.load(Ordering::Acquire)));
    }

    fn check_cancelled(&self) -> Result<(), MigrationError> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err(MigrationError::Database(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_INTERRUPT),
                None,
            )));
        }
        Ok(())
    }
}

impl std::fmt::Display for MigrationPreflightError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(MigrationError::InconsistentHistory { .. }) => write!(
                formatter,
                "This version of Exec cannot open this local data. Update Exec to continue."
            ),
            Self::Database(_) | Self::Corrupt | Self::Io(_) => {
                write!(formatter, "Exec could not verify its local data.")
            }
            Self::InsufficientSpace {
                required,
                available,
            } => write!(
                formatter,
                "Exec needs {} more bytes of free space to update local conversations.",
                required.saturating_sub(*available)
            ),
        }
    }
}

impl std::error::Error for MigrationPreflightError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Corrupt | Self::InsufficientSpace { .. } => None,
        }
    }
}

impl From<MigrationError> for MigrationPreflightError {
    fn from(error: MigrationError) -> Self {
        Self::Database(error)
    }
}

/// Validate an existing database and reserve enough filesystem headroom before
/// the writable connection can create a ledger row or apply schema changes.
pub fn preflight(path: &Path) -> Result<(), MigrationPreflightError> {
    let control = MigrationControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
    preflight_controlled(path, &control)
}

pub fn preflight_controlled(
    path: &Path,
    control: &MigrationControl,
) -> Result<(), MigrationPreflightError> {
    control.phase(MigrationPhase::CheckingSpace);
    control.check_cancelled()?;
    let available = available_space(path.parent().unwrap_or_else(|| Path::new(".")))
        .map_err(MigrationPreflightError::Io)?;
    preflight_with_available_space_controlled(path, available, control)
}

#[cfg(test)]
fn preflight_with_available_space(
    path: &Path,
    available: u64,
) -> Result<(), MigrationPreflightError> {
    let control = MigrationControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
    preflight_with_available_space_controlled(path, available, &control)
}

fn preflight_with_available_space_controlled(
    path: &Path,
    available: u64,
    control: &MigrationControl,
) -> Result<(), MigrationPreflightError> {
    let mut wal_bytes = 0;
    let mut connection_to_check = None;
    if path.exists() && path.metadata().map_err(MigrationPreflightError::Io)?.len() > 0 {
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(MigrationError::Database)?;
        let has_ledger: bool = connection
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
                [],
                |_| Ok(true),
            )
            .optional()
            .map_err(MigrationError::Database)?
            .unwrap_or(false);
        let applied = if has_ledger {
            applied_versions(&connection).map_err(MigrationError::Database)?
        } else {
            Vec::new()
        };
        let current = verify_history(&applied)?;
        if current >= latest_version() {
            return Ok(());
        }
        wal_bytes = file_size(&wal_path(path))?;
        connection_to_check = Some(connection);
    }

    let required = MINIMUM_MIGRATION_SPACE.max(
        wal_bytes
            .saturating_mul(2)
            .saturating_add(MINIMUM_V4_ESTIMATE),
    );
    if available < required {
        return Err(MigrationPreflightError::InsufficientSpace {
            required,
            available,
        });
    }

    if let Some(connection) = connection_to_check {
        control.phase(MigrationPhase::CheckingConversations);
        control.check_cancelled()?;
        control.install_interrupt_handler(&connection);
        let quick_check: String = connection
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(MigrationError::Database)?;
        if quick_check != "ok" {
            return Err(MigrationPreflightError::Corrupt);
        }
    }
    Ok(())
}

/// Return whether startup must run an existing database through migration.
///
/// This inspection is read-only and deliberately does not run integrity work.
/// It exists only to avoid flashing the upgrade window for a new or already
/// current database. Full validation remains mandatory in `preflight`.
pub fn requires_upgrade(path: &Path) -> Result<bool, MigrationPreflightError> {
    if !path.exists() || path.metadata().map_err(MigrationPreflightError::Io)?.len() == 0 {
        return Ok(false);
    }
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(MigrationError::Database)?;
    let has_ledger: bool = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
            [],
            |_| Ok(true),
        )
        .optional()
        .map_err(MigrationError::Database)?
        .unwrap_or(false);
    let applied = if has_ledger {
        applied_versions(&connection).map_err(MigrationError::Database)?
    } else {
        Vec::new()
    };
    Ok(verify_history(&applied)? < latest_version())
}

/// Whether opening this database will cross the pre-V39 to V39 boundary.
///
/// A database may skip directly from any earlier valid version to V39, so the
/// backup protects every existing schema history before that destructive step.
/// The guard remains dormant until V39 lands and ignores new databases.
pub fn requires_pre_v39_backup(path: &Path) -> Result<bool, MigrationPreflightError> {
    if latest_version() < 39 || !path.exists() {
        return Ok(false);
    }
    Ok(matches!(schema_version(path)?, Some(version) if version < 39))
}

/// Read the worktree roots while V38 still owns the `threads` layout.
pub fn legacy_worktree_paths(path: &Path) -> Result<Vec<PathBuf>, MigrationPreflightError> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(MigrationError::Database)?;
    let mut statement = connection
        .prepare(
            "SELECT DISTINCT worktree_path FROM threads WHERE deleted_at IS NULL ORDER BY worktree_path",
        )
        .map_err(MigrationError::Database)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(MigrationError::Database)?;
    let paths = rows
        .map(|row| row.map(PathBuf::from).map_err(MigrationError::Database))
        .collect::<Result<Vec<_>, _>>()
        .map_err(MigrationPreflightError::Database)?;
    Ok(paths)
}

fn schema_version(path: &Path) -> Result<Option<i64>, MigrationPreflightError> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(MigrationError::Database)?;
    let has_ledger: bool = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
            [],
            |_| Ok(true),
        )
        .optional()
        .map_err(MigrationError::Database)?
        .unwrap_or(false);
    if !has_ledger {
        return Ok(None);
    }
    let versions = applied_versions(&connection).map_err(MigrationError::Database)?;
    Ok(Some(verify_history(&versions)?))
}

fn wal_path(path: &Path) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push("-wal");
    PathBuf::from(value)
}

fn file_size(path: &Path) -> Result<u64, MigrationPreflightError> {
    match path.metadata() {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(MigrationPreflightError::Io(error)),
    }
}

#[cfg(unix)]
pub fn available_space(path: &Path) -> Result<u64, std::io::Error> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid path"))?;
    let mut statistics = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    let result = unsafe { libc::statvfs(path.as_ptr(), statistics.as_mut_ptr()) };
    if result != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let statistics = unsafe { statistics.assume_init() };
    Ok(u64::from(statistics.f_bavail).saturating_mul(statistics.f_frsize))
}

#[cfg(windows)]
pub fn available_space(path: &Path) -> Result<u64, std::io::Error> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0_u64;
    let result = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(available)
    }
}

#[cfg(not(any(unix, windows)))]
pub fn available_space(_path: &Path) -> Result<u64, std::io::Error> {
    Ok(u64::MAX)
}

impl std::fmt::Display for MigrationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(error) => write!(formatter, "{error}"),
            Self::InconsistentHistory {
                applied,
                latest_known,
            } => write!(
                formatter,
                "local database schema history is incompatible with this development baseline (recorded versions {applied:?}, this build knows up to v{latest_known})"
            ),
        }
    }
}

impl From<rusqlite::Error> for MigrationError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

impl std::error::Error for MigrationError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::InconsistentHistory { .. } => None,
        }
    }
}

/// Bring `connection` up to [`latest_version`], returning the versions applied.
pub fn run(connection: &Connection) -> Result<Vec<i64>, MigrationError> {
    let control = MigrationControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
    run_controlled(connection, &control)
}

pub fn run_controlled(
    connection: &Connection,
    control: &MigrationControl,
) -> Result<Vec<i64>, MigrationError> {
    run_controlled_through(connection, control, latest_version())
}

fn run_controlled_through(
    connection: &Connection,
    control: &MigrationControl,
    target_version: i64,
) -> Result<Vec<i64>, MigrationError> {
    assert_well_formed();
    assert!(target_version <= latest_version());
    control.install_interrupt_handler(connection);
    connection.execute_batch(LEDGER_TABLE)?;

    let applied = applied_versions(connection)?;
    let current = verify_history(&applied)?;

    let mut newly_applied = Vec::new();
    for migration in MIGRATIONS
        .iter()
        .filter(|migration| migration.version > current && migration.version <= target_version)
    {
        control.phase(MigrationPhase::UpdatingConversations);
        control.check_cancelled()?;
        // Some migrations must rebuild a parent table that already owns durable child rows
        // or delete across a foreign-key cycle.
        // SQLite cannot disable foreign-key enforcement inside a transaction,
        // so suspend enforcement only around those transactions, validate
        // every relationship before commit, and restore the connection pragma
        // before returning to runtime code.
        let suspend_foreign_keys = migration.suspends_foreign_keys
            && connection.query_row("PRAGMA foreign_keys", [], |row| row.get::<_, bool>(0))?;
        if suspend_foreign_keys {
            connection.pragma_update(None, "foreign_keys", "OFF")?;
        }
        let migration_result = (|| -> Result<(), MigrationError> {
            let transaction = connection.unchecked_transaction()?;
            apply_migration(&transaction, migration)?;
            control.check_cancelled()?;
            control.phase(MigrationPhase::VerifyingUpdate);
            control.check_cancelled()?;
            validate_transaction(
                &transaction,
                migration.version,
                current == 0
                    && migration.version == target_version
                    && target_version == latest_version(),
            )?;
            control.check_cancelled()?;
            transaction.execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, ?2)",
                params![migration.version, chrono::Utc::now().timestamp()],
            )?;
            control.check_cancelled()?;
            transaction.commit()?;
            Ok(())
        })();
        let restore_result = if suspend_foreign_keys {
            connection
                .pragma_update(None, "foreign_keys", "ON")
                .map_err(MigrationError::Database)
        } else {
            Ok(())
        };
        match (migration_result, restore_result) {
            (Err(error), _) | (Ok(()), Err(error)) => return Err(error),
            (Ok(()), Ok(())) => {}
        }
        newly_applied.push(migration.version);
    }
    Ok(newly_applied)
}

#[cfg(test)]
fn run_through(connection: &Connection, target_version: i64) -> Result<Vec<i64>, MigrationError> {
    let control = MigrationControl::new(Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
    run_controlled_through(connection, &control, target_version)
}

fn validate_transaction(
    transaction: &rusqlite::Transaction<'_>,
    migration_version: i64,
    full_database: bool,
) -> Result<(), rusqlite::Error> {
    let foreign_key_violations: i64 =
        transaction.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })?;
    if foreign_key_violations != 0 {
        return Err(rusqlite::Error::ExecuteReturnedResults);
    }
    if full_database {
        require_quick_check(transaction, "PRAGMA quick_check")?;
    } else if migration_version == 4 {
        validate_v4_structures(transaction)?;
    }
    Ok(())
}

fn validate_v4_structures(transaction: &rusqlite::Transaction<'_>) -> Result<(), rusqlite::Error> {
    // Preflight already proved every legacy page healthy. V4 adds literal
    // columns, triggers, and empty normalized tables, so validate those new
    // physical structures rather than rescanning unchanged legacy payload.
    for query in [
        "PRAGMA quick_check('conversation_item_identities')",
        "PRAGMA quick_check('conversation_item_content_blocks')",
        "PRAGMA quick_check('artifact_ingests')",
    ] {
        require_quick_check(transaction, query)?;
    }
    let schema_objects: i64 = transaction.query_row(
        r#"
        SELECT COUNT(*) FROM sqlite_master WHERE name IN (
          'conversation_items_v2_state_insert',
          'conversation_items_v2_state_update',
          'conversation_item_identities',
          'conversation_item_identities_owner_insert',
          'conversation_item_identities_owner_update',
          'conversation_turns_terminal_source_idx',
          'conversation_item_content_blocks',
          'conversation_content_blocks_artifact_idx',
          'conversation_content_blocks_tenant_insert',
          'conversation_content_blocks_tenant_update',
          'artifact_ingests'
        )
        "#,
        [],
        |row| row.get(0),
    )?;
    if schema_objects != 11 {
        return Err(rusqlite::Error::ExecuteReturnedResults);
    }
    Ok(())
}

fn require_quick_check(
    transaction: &rusqlite::Transaction<'_>,
    query: &str,
) -> Result<(), rusqlite::Error> {
    let result: String = transaction.query_row(query, [], |row| row.get(0))?;
    if result == "ok" {
        Ok(())
    } else {
        Err(rusqlite::Error::ExecuteReturnedResults)
    }
}

fn applied_versions(connection: &Connection) -> Result<Vec<i64>, rusqlite::Error> {
    let mut statement =
        connection.prepare("SELECT version FROM schema_migrations ORDER BY version")?;
    let versions = statement
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(versions)
}

fn verify_history(applied: &[i64]) -> Result<i64, MigrationError> {
    let latest_known = latest_version();
    let contiguous_from_one = applied
        .iter()
        .enumerate()
        .all(|(index, version)| *version == index as i64 + 1);
    let within_known_range = applied.last().copied().unwrap_or(0) <= latest_known;

    if contiguous_from_one && within_known_range {
        return Ok(applied.last().copied().unwrap_or(0));
    }
    Err(MigrationError::InconsistentHistory {
        applied: applied.to_vec(),
        latest_known,
    })
}

fn assert_well_formed() {
    for (index, migration) in MIGRATIONS.iter().enumerate() {
        let expected = index as i64 + 1;
        assert_eq!(
            migration.version, expected,
            "migration list must be contiguous and ascending from 1"
        );
    }
}

/// FNV-1a over migration SQL. It is not cryptographic. Its only job is to
/// prevent an accidental in-place edit of a released migration.
#[cfg(test)]
fn fingerprint(sql: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in sql.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TemporaryDirectory(PathBuf);

    impl TemporaryDirectory {
        fn create(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TemporaryDirectory {
        fn drop(&mut self) {
            if let Err(error) = std::fs::remove_dir_all(&self.0) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!(
                        "failed to remove temporary migration fixture {}: {error}",
                        self.0.display()
                    );
                }
            }
        }
    }

    // V41 is defined by the predecessor schema rather than a static SQL body.
    // Its resolved V40-fixture statements are frozen in `v41_tests`; this
    // marker prevents the static-SQL loop below from treating an empty hash as
    // meaningful protection.
    const V41_RESOLVED_FIXTURE: &str = "resolved-v41-preservation-fixture";

    const FROZEN: &[(i64, &str)] = &[
        (1, "bde0fe0b554a3efe"),
        (2, "4f44cf7daa2762d1"),
        (3, "27fc2d9f176e4a02"),
        (4, "cd0f53c703ded145"),
        (5, "3b478db140528c9c"),
        (6, "9e5eaa641af0f74e"),
        (7, "58013689b18d9c10"),
        (8, "7cfa48242ce7a3f5"),
        (9, "e9eee1e622fa202e"),
        (10, "698f6efa43e79cc3"),
        (11, "e6546eae1f32052b"),
        (12, "230d783b5186b9e5"),
        (13, "3c7478f4ea8fccf0"),
        (14, "6bf2013a3eb55f4a"),
        (15, "df01c37d4e91ef9d"),
        (16, "128eac601e526353"),
        (17, "f99d8836fa0b4360"),
        (18, "1b0b33ab93acd554"),
        (19, "a1889a70040e707b"),
        (20, "8693bcbadf5a5510"),
        (21, "fa683d0cd87e7681"),
        (22, "db0a37c9c364377f"),
        (23, "8895c122949229ea"),
        (24, "2dbc6172ebf642de"),
        (25, "5627c84e81683046"),
        (26, "c38012447126f1fe"),
        (27, "b59c559eab399374"),
        (28, "f4f3cc85adc236ca"),
        (29, "14526fe882263e37"),
        (30, "4026c681ecd45678"),
        (31, "143b587e587d0c58"),
        (32, "8b149707a36c93a3"),
        (33, "5afa43444bee1ff6"),
        (34, "09dbb349763d3685"),
        (35, "b219a741539084b7"),
        (36, "328751e3f022fddc"),
        (37, "e4134f1e939dab15"),
        (38, "e07efa3b57859b05"),
        (39, "eaf57a8296c32a9e"),
        (40, "f176c0d75a540b9e"),
        (41, V41_RESOLVED_FIXTURE),
        (42, "764c4dc8981130a9"),
        (43, "d04dd588f3e64d84"),
        (44, "e8e12551f4c9fb7c"),
        (45, "2ae161dbe2f70fad"),
        (46, "94f1dffd07ed935e"),
        (47, "ef9ca8849c4e476d"),
        (48, "9b4825886ecb5eec"),
        (49, "f16131a155fc2d98"),
        (50, "5967032f8dfb9b7d"),
        (51, "4f388d022dbc1e75"),
        (52, "a095a8ad6cb4fd66"),
        (53, "823d1568066ca34b"),
        (54, "7f8a3bdaff713e51"),
        (55, "8dd69ba585825271"),
        (56, "15f92b4d45ff78b7"),
        (57, "f495215607d3b403"),
        (58, "e1d19958113f69f2"),
        (59, "d7c77d54d098c799"),
        (60, "69b552fc8e00ebcb"),
        (61, "a269835bee797171"),
        (62, "2641103b0c38056e"),
        (63, "d3e4e2c6fbc26ee0"),
        (64, "4bbe8c22454fe940"),
        (65, "14da224095425c88"),
        (66, "d1bdcf2a8823136d"),
        (67, "8ea481e5d7c18ed4"),
        (68, "57bb0d947e7996d0"),
        (69, "c6c00f0ba633042a"),
        (70, "c9e07b3616d90cf4"),
        (71, "f360d7f7bab3f453"),
        (72, "694c7ef1d9d27867"),
        (73, "622f67029eacd58e"),
        (74, "ab69fd5c53ccd3d1"),
        (75, "dcec4e1eed2ecacd"),
        (76, "eba50f6db46514b4"),
    ];

    fn fresh() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .unwrap();
        connection
    }

    #[test]
    fn v48_backfills_legacy_mailbox_reports_without_hiding_the_latest_result() {
        let connection = fresh();
        run_through(&connection, 47).unwrap();
        connection
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','Exec','local','/tmp/x','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','Exec',1,1,1,'main','/tmp/x');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','Exec','codex','generated',1,1);
                 INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','Exec','chat',1,1);
                 INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);
                 INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-1','run-1','reviewer','Reviewer',0,'read_only','Review','Review this.', 'active',1,1,1);
                 INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,ended_at_ms) VALUES('worker-1',1,0,'managed','codex','succeeded',0,1,1);
                 INSERT INTO orchestration_mailbox(entry_id,worker_id,generation,sequence,kind,payload_text,idempotency_key,created_at_ms) VALUES
                   ('mail-1','worker-1',1,1,'report','Early progress','legacy-1',1),
                   ('mail-2','worker-1',1,2,'report','Final result','legacy-2',2);",
            )
            .unwrap();

        run_through(&connection, 48).unwrap();

        let reports: Vec<(String, String, i64)> = connection
            .prepare(
                "SELECT summary,state,revision FROM orchestration_worker_reports
                 WHERE worker_id='worker-1' ORDER BY revision",
            )
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            reports,
            vec![
                ("Early progress".to_string(), "superseded".to_string(), 1),
                ("Final result".to_string(), "current".to_string(), 2),
            ]
        );
        let current: String = connection
            .query_row(
                "SELECT current_report_id FROM orchestration_worker_delivery_outcomes
                 WHERE worker_id='worker-1' AND generation=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(current, "legacy_mailbox_mail-2");
    }

    #[test]
    fn benchmark_fixture_guard_removes_its_exact_directory() {
        let path = {
            let directory = TemporaryDirectory::create("exec-v4-cleanup-test");
            let path = directory.path().to_path_buf();
            std::fs::write(path.join("fixture"), b"temporary").unwrap();
            path
        };
        assert!(!path.exists());
    }

    fn table_names(connection: &Connection) -> Vec<String> {
        let mut statement = connection
            .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    fn apply_through(connection: &Connection, count: usize) {
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..count] {
            if migration.suspends_foreign_keys {
                connection
                    .pragma_update(None, "foreign_keys", "OFF")
                    .unwrap();
            }
            let transaction = connection.unchecked_transaction().unwrap();
            apply_migration(&transaction, migration).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
            if migration.suspends_foreign_keys {
                connection
                    .pragma_update(None, "foreign_keys", "ON")
                    .unwrap();
            }
        }
    }

    fn apply_through_v7(connection: &Connection) {
        apply_through(connection, 7);
    }

    fn apply_through_v8(connection: &Connection) {
        apply_through(connection, 8);
    }

    #[test]
    fn work_scope_migration_preserves_repository_threads_and_child_foreign_keys() {
        let connection = fresh();
        apply_through_v7(&connection);
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','person@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,
                  branch,worktree_path,kind
                ) VALUES(
                  'thread-1','repository-1','user-1','Thread',1,1,1,
                  'main','/tmp/thread-1','repository'
                );
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
                ) VALUES(
                  'conversation-1','thread-1','user-1','Saved','codex','generated',1,1
                );
                INSERT INTO conversation_items(
                  id,conversation_id,user_id,sequence,source,kind,content_origin,
                  text_content,created_at
                ) VALUES(
                  'item-1','conversation-1','user-1',1,'user','user_message',
                  'human_provided','Keep this',1
                );
                "#,
            )
            .unwrap();

        assert_eq!(
            run(&connection).unwrap(),
            (8..=latest_version()).collect::<Vec<_>>()
        );
        let repository_thread: (Option<String>, String, String) = connection
            .query_row(
                "SELECT repository_id,kind,branch FROM threads WHERE id='thread-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            repository_thread,
            (
                Some("repository-1".into()),
                "repository".into(),
                "main".into()
            )
        );
        let saved_text: String = connection
            .query_row(
                "SELECT text_content FROM conversation_items WHERE id='item-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(saved_text, "Keep this");
        let violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0);
    }

    #[test]
    fn task_migration_deletes_project_history_and_preserves_repository_and_task_threads() {
        let connection = fresh();
        apply_through_v8(&connection);
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','person@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,
                  branch,worktree_path,kind
                ) VALUES
                  (
                    'thread-repository','repository-1','user-1','Repository',1,1,1,
                    'main','/tmp/repository','repository'
                  ),
                  (
                    'thread-inbox',NULL,'user-1','Inbox',2,2,2,
                    '','/tmp/work_scopes/thread-inbox','work_inbox'
                  ),
                  (
                    'thread-project',NULL,'user-1','Project',3,3,3,
                    '','/tmp/work_scopes/thread-project','work_project'
                  );
                INSERT INTO work_scope_metadata(
                  thread_id,user_id,category,instructions,context_revision,created_at,updated_at
                ) VALUES
                  ('thread-inbox','user-1','','',0,1,1),
                  ('thread-project','user-1','Planning','Project instructions',0,1,1);
                INSERT INTO work_context_items(
                  id,thread_id,user_id,display_name,media_type,byte_count,sha256,relative_path,created_at
                ) VALUES(
                  'context-project','thread-project','user-1','Context','text/plain',10,'sha-context',
                  'context.txt',1
                );
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
                ) VALUES
                  (
                    'conversation-repository','thread-repository','user-1','Repository','codex',
                    'generated','ready',1,1
                  ),
                  (
                    'conversation-inbox','thread-inbox','user-1','Inbox','codex',
                    'generated','ready',2,2
                  ),
                  (
                    'conversation-project','thread-project','user-1','Project','codex',
                    'generated','ready',3,3
                  );
                UPDATE threads
                  SET last_active_conversation_id = 'conversation-project'
                  WHERE id = 'thread-project';
                INSERT INTO conversation_items(
                  id,conversation_id,user_id,sequence,source,kind,content_origin,
                  text_content,created_at
                ) VALUES
                  (
                    'item-repository','conversation-repository','user-1',1,'user','user_message',
                    'human_provided','Keep repository',1
                  ),
                  (
                    'item-inbox','conversation-inbox','user-1',1,'user','user_message',
                    'human_provided','Keep task',2
                  ),
                  (
                    'item-project','conversation-project','user-1',1,'user','user_message',
                    'human_provided','Delete project',3
                  );
                INSERT INTO conversation_turns(
                  id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at
                ) VALUES(
                  'turn-project','conversation-project','item-project',1,'codex',3,3
                );
                UPDATE conversation_items SET turn_id = 'turn-project' WHERE id = 'item-project';
                INSERT INTO conversation_item_identities(
                  conversation_id,canonical_key,conversation_item_id
                ) VALUES('conversation-project','user:1','item-project');
                INSERT INTO artifact_objects(
                  id,user_id,sha256,byte_count,media_type,classification,storage_path,created_at
                ) VALUES(
                  'artifact-project','user-1','sha-artifact',10,'text/plain','other',
                  '/tmp/artifact-project',3
                );
                INSERT INTO conversation_item_content_blocks(
                  id,user_id,conversation_item_id,block_key,ordinal,content_model_version,
                  semantic_type,revision,storage_kind,inline_text,complete,content_sha256,
                  byte_count,created_at,updated_at
                ) VALUES(
                  'block-project','user-1','item-project','block-1',0,1,
                  'text',0,'inline_text','Delete project',1,'sha-block',14,3,3
                );
                INSERT INTO conversation_item_artifacts(
                  id,conversation_item_id,artifact_id,relation,created_at
                ) VALUES('item-artifact-project','item-project','artifact-project','other',3);
                INSERT INTO turn_execution_evidence(
                  id,turn_id,thread_id,patch_artifact_id,verification_status,outcome_source,recorded_at
                ) VALUES(
                  'evidence-project','turn-project','thread-project','artifact-project',
                  'unknown','harness',3
                );
                INSERT INTO artifact_ingests(
                  id,user_id,conversation_id,turn_id,owner_canonical_key,artifact_stream_key,
                  block_key,ordinal,content_model_version,semantic_type,revision,
                  capability_token_hash,staging_name,media_type,maximum_bytes,status,
                  expires_at,started_at,updated_at
                ) VALUES(
                  'ingest-project','user-1','conversation-project','turn-project','owner',
                  'stream','block-1',0,1,'text',0,'token','staging','text/plain',100,
                  'open',30,3,3
                );
                INSERT INTO realtime_sessions(
                  id,conversation_id,user_id,provider,model,voice,started_at
                ) VALUES(
                  'session-project','conversation-project','user-1','openai','model','voice',3
                );
                INSERT INTO usage_events(
                  id,request_id,user_id,thread_id,realtime_session_id,capability,path,provider,
                  status,created_at,updated_at
                ) VALUES(
                  'usage-project','request-project','user-1','thread-project','session-project',
                  'realtime','direct','openai','ok',3,3
                );
                "#,
            )
            .unwrap();

        assert_eq!(
            run(&connection).unwrap(),
            (9..=latest_version()).collect::<Vec<_>>()
        );
        let preserved_threads = connection
            .prepare("SELECT id,kind FROM threads ORDER BY id")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            preserved_threads,
            vec![
                ("thread-inbox".to_string(), "task".to_string()),
                ("thread-repository".to_string(), "repository".to_string()),
            ]
        );
        for preserved in [
            ("conversations", "conversation-repository"),
            ("conversations", "conversation-inbox"),
            ("conversation_items", "item-repository"),
            ("conversation_items", "item-inbox"),
        ] {
            let query = format!("SELECT COUNT(*) FROM {} WHERE id = ?1", preserved.0);
            let count: i64 = connection
                .query_row(&query, [preserved.1], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 1, "{} should preserve {}", preserved.0, preserved.1);
        }
        for deleted in [
            ("threads", "thread-project"),
            ("conversations", "conversation-project"),
            ("conversation_items", "item-project"),
            ("conversation_turns", "turn-project"),
            ("conversation_item_artifacts", "item-artifact-project"),
            ("turn_execution_evidence", "evidence-project"),
            ("artifact_ingests", "ingest-project"),
            ("realtime_sessions", "session-project"),
            ("usage_events", "usage-project"),
        ] {
            let query = format!("SELECT COUNT(*) FROM {} WHERE id = ?1", deleted.0);
            let count: i64 = connection
                .query_row(&query, [deleted.1], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 0, "{} should delete {}", deleted.0, deleted.1);
        }
        let tables = table_names(&connection);
        assert!(!tables.contains(&"work_scope_metadata".to_string()));
        assert!(!tables.contains(&"work_context_items".to_string()));
        let violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(violations, 0);
    }

    #[test]
    fn v71_task_scope_schema_enforces_kind_ownership_and_one_live_task_scope() {
        let connection = super::v66_tests::connection_through(71);
        connection
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.com',1,1)",
                [],
            )
            .unwrap();

        for invalid in [
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('bad-repository',NULL,'user-1','Bad',1,1,1,'main','/tmp/bad','repository')",
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('bad-task','missing','user-1','Bad',1,1,1,'','/tmp/bad','task')",
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('bad-kind',NULL,'user-1','Bad',1,1,1,'','/tmp/bad','work_project')",
        ] {
            assert!(connection.execute(invalid, []).is_err());
        }

        connection
            .execute(
                "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('task-1',NULL,'user-1','',1,1,1,'','/tmp/task-1','task')",
                [],
            )
            .unwrap();
        assert!(connection
            .execute(
                "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) VALUES('task-2',NULL,'user-1','',1,1,1,'','/tmp/task-2','task')",
                [],
            )
            .is_err());
    }

    #[test]
    fn work_scope_migration_rejects_legacy_ambient_repository_rows() {
        let connection = fresh();
        apply_through_v7(&connection);
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','person@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,
                  branch,worktree_path,kind
                ) VALUES(
                  'ambient-1','repository-1','user-1','Ambient',1,1,1,
                  'main','/tmp/ambient-1','ambient'
                );
                "#,
            )
            .unwrap();

        assert!(run(&connection).is_err());
        assert_eq!(
            applied_versions(&connection).unwrap(),
            (1..=7).collect::<Vec<_>>()
        );
        let preserved: String = connection
            .query_row(
                "SELECT repository_id FROM threads WHERE id='ambient-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(preserved, "repository-1");
        let foreign_keys: bool = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert!(foreign_keys, "a failed rebuild must restore enforcement");
    }

    #[test]
    fn cancelling_work_scope_rebuild_rolls_back_and_restores_foreign_keys() {
        let connection = fresh();
        apply_through_v7(&connection);
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel_during_verification = cancelled.clone();
        let control = MigrationControl::new(
            cancelled,
            Arc::new(move |phase| {
                if phase == MigrationPhase::VerifyingUpdate {
                    cancel_during_verification.store(true, Ordering::Release);
                }
            }),
        );

        assert!(run_controlled(&connection, &control).is_err());
        assert_eq!(
            applied_versions(&connection).unwrap(),
            (1..=7).collect::<Vec<_>>()
        );
        let repository_not_null: bool = connection
            .query_row(
                "SELECT \"notnull\" FROM pragma_table_info('threads') WHERE name='repository_id'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(
            repository_not_null,
            "cancelled migration must keep the V7 table"
        );
        let foreign_keys: bool = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert!(foreign_keys, "cancelled migration must restore enforcement");
    }

    #[test]
    fn a_fresh_database_reaches_the_bootstrap_schema_with_intact_foreign_keys() {
        let connection = fresh();

        assert_eq!(
            run(&connection).unwrap(),
            (1..=latest_version()).collect::<Vec<_>>()
        );
        let violations: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(
            violations, 0,
            "fresh schema must have no dangling references"
        );
    }

    #[test]
    fn a_second_open_applies_nothing() {
        let connection = fresh();
        run(&connection).unwrap();

        assert!(run(&connection).unwrap().is_empty());
    }

    #[test]
    fn bootstrap_contains_only_current_runtime_storage() {
        let connection = fresh();
        run(&connection).unwrap();
        let tables = table_names(&connection);

        for required in [
            "users",
            "repositories",
            "threads",
            "conversations",
            "conversation_items",
            "conversation_turns",
            "artifact_objects",
            "conversation_item_artifacts",
            "turn_execution_evidence",
            "harness_installations",
            "harness_enablements",
            "model_profiles",
            "realtime_sessions",
            "usage_events",
            "collection_installations",
            "repository_data_policies",
            "collection_policy_snapshots",
            "cloud_collection_outbox",
        ] {
            assert!(
                tables.contains(&required.to_string()),
                "bootstrap is missing current table {required}"
            );
        }
        for obsolete in [
            "projects",
            "messages",
            "tool_calls",
            "tool_results",
            "events",
            "tasks",
            "task_events",
            "legacy_conversation_item_map",
            "work_scope_metadata",
            "work_context_items",
            "mcp_integrations",
            "mcp_integration_secret_metadata",
            "mcp_integration_test_results",
            "mcp_delivery_settings",
            "mcp_delivery_audit",
            "mcp_secret_write_intents",
        ] {
            assert!(
                !tables.contains(&obsolete.to_string()),
                "bootstrap must not recreate obsolete table {obsolete}"
            );
        }
    }

    #[test]
    fn bootstrap_accepts_a_real_harness_bound_conversation() {
        let connection = fresh();
        run(&connection).unwrap();
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','dev@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
                ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/thread-1');
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
                ) VALUES('conversation-1','thread-1','user-1','Fresh','codex','generated',1,1);
                INSERT INTO conversation_items(
                  id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at
                ) VALUES('item-1','conversation-1','user-1',1,'user','user_message','human_provided','Start fresh',1);
                "#,
            )
            .unwrap();

        let harness: String = connection
            .query_row(
                "SELECT harness_id FROM conversations WHERE id='conversation-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(harness, "codex");
    }

    #[test]
    fn a_newer_or_non_contiguous_schema_history_is_rejected() {
        let connection = fresh();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        connection
            .execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES(2, 0)",
                [],
            )
            .unwrap();

        let error = run(&connection).expect_err("unknown schema history must not be guessed at");
        assert!(matches!(error, MigrationError::InconsistentHistory { .. }));
    }

    #[test]
    fn no_bootstrap_table_declares_a_column_twice() {
        let connection = fresh();
        run(&connection).unwrap();

        for table in table_names(&connection) {
            let mut statement = connection
                .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
                .unwrap();
            let mut columns: Vec<String> = statement
                .query_map([], |row| row.get::<_, String>(0))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            let declared = columns.len();
            columns.sort();
            columns.dedup();
            assert_eq!(
                columns.len(),
                declared,
                "table {table} declares a duplicate column"
            );
        }
    }

    #[test]
    fn organization_ownership_is_additive_and_preserves_existing_usage() {
        // A person upgrading Exec must keep every queued usage event. The new
        // ownership columns are added, existing rows survive untouched, and
        // their pre-organization ownership is left explicitly unknown rather
        // than being guessed at.
        let connection = fresh();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..5] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }
        connection
            .execute_batch(
                "INSERT INTO users(id,email,display_name,updated_at,last_seen_at) \
                   VALUES('user-1','person@example.com','Person',1,1); \
                 INSERT INTO usage_events( \
                   id,request_id,user_id,capability,path,provider,status,total_cost_usd,created_at,updated_at \
                 ) VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok','0.25',1,1);",
            )
            .unwrap();

        assert_eq!(
            run(&connection).unwrap(),
            (6..=latest_version()).collect::<Vec<_>>()
        );

        let (owner, unsendable, cost): (Option<String>, Option<String>, String) = connection
            .query_row(
                "SELECT organization_id,unsendable_reason,total_cost_usd \
                 FROM usage_events WHERE request_id='request-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(owner, None, "legacy usage ownership must not be invented");
        assert_eq!(unsendable, None, "legacy usage must still be sendable");
        assert_eq!(cost, "0.25", "existing usage data must survive untouched");
    }

    #[test]
    fn local_storage_holds_no_durable_organization_business_tables() {
        // Organizations are cloud account state. SQLite may only carry
        // organization ownership on outbox rows.
        let connection = fresh();
        run(&connection).unwrap();
        for table in table_names(&connection) {
            assert!(
                !table.starts_with("organization"),
                "SQLite must not store organization business data: found {table}"
            );
        }
    }

    #[test]
    fn frozen_migrations_are_never_edited_in_place() {
        assert_eq!(FROZEN.len(), MIGRATIONS.len());
        for (migration, (version, expected)) in MIGRATIONS.iter().zip(FROZEN) {
            assert_eq!(migration.version, *version);
            if *expected == V41_RESOLVED_FIXTURE {
                assert_eq!(migration.version, V41_VERSION);
                assert!(migration.sql.is_empty());
                continue;
            }
            assert_eq!(
                fingerprint(migration.sql),
                *expected,
                "migration v{version} must not be edited in place"
            );
        }
    }

    #[test]
    fn transcript_migrations_are_additive_and_keep_legacy_rows_unchanged() {
        let connection = fresh();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..3] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','dev@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
                ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/thread-1');
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
                ) VALUES('conversation-1','thread-1','user-1','Legacy','codex','generated',1,1);
                INSERT INTO conversation_items(
                  id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at
                ) VALUES('item-1','conversation-1','user-1',1,'harness','assistant_message','harness_generated','Saved response',1);
                INSERT INTO conversation_turns(
                  id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at
                ) VALUES('turn-1','conversation-1','item-1',1,'codex',1,1);
                "#,
            )
            .unwrap();

        assert_eq!(
            run(&connection).unwrap(),
            (4..=latest_version()).collect::<Vec<_>>()
        );
        let legacy: (String, i64, Option<String>, i64, Option<String>, String) = connection
            .query_row(
                "SELECT text_content, revision, conversation_item_identities.canonical_key, recovered, output_disposition, \
                        (SELECT transcript_protocol FROM conversations WHERE id='conversation-1') \
                 FROM conversation_items \
                 LEFT JOIN conversation_item_identities \
                   ON conversation_item_identities.conversation_item_id=conversation_items.id \
                 LEFT JOIN conversation_turns ON conversation_turns.id='turn-1' \
                 WHERE conversation_items.id='item-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
            )
            .unwrap();
        assert_eq!(
            legacy,
            ("Saved response".into(), 0, None, 0, None, "v1".into())
        );
        let tables = table_names(&connection);
        assert!(tables.contains(&"conversation_item_content_blocks".to_string()));
        assert!(tables.contains(&"conversation_item_identities".to_string()));
        assert!(tables.contains(&"artifact_ingests".to_string()));
        connection
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','other@example.com',1,1)",
                [],
            )
            .unwrap();
        let tenant_mismatch = connection.execute(
            "INSERT INTO conversation_item_content_blocks( \
               id,user_id,conversation_item_id,block_key,ordinal,content_model_version, \
               semantic_type,revision,storage_kind,inline_text,complete,content_sha256,created_at,updated_at \
             ) VALUES( \
               'block-1','user-2','item-1','text',0,1,'assistant.message',0, \
               'inline_text','wrong tenant',1,'hash',1,1 \
             )",
            [],
        );
        assert!(tenant_mismatch.is_err());
    }

    #[test]
    fn transcript_migrations_forbid_rebuilds_and_non_constant_defaults() {
        for migration in [MIGRATION_V4] {
            let uppercase = migration.to_ascii_uppercase();
            assert!(!uppercase.contains("DROP TABLE"));
            assert!(!uppercase.contains("RENAME TO"));
            assert!(!uppercase.contains("VACUUM"));
            assert!(!uppercase.contains("CURRENT_TIMESTAMP"));
            for statement in migration.split(';') {
                let normalized = statement.trim().to_ascii_uppercase();
                if normalized.starts_with("ALTER TABLE") && normalized.contains("NOT NULL") {
                    assert!(
                        normalized.contains(" DEFAULT "),
                        "non-null added column requires a literal default: {statement}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_failed_v4_transaction_leaves_v3_intact() {
        let connection = fresh();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..3] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }

        let transaction = connection.unchecked_transaction().unwrap();
        let malformed = format!("{MIGRATION_V4}\nTHIS IS NOT SQL;");
        assert!(transaction.execute_batch(&malformed).is_err());
        drop(transaction);

        assert_eq!(applied_versions(&connection).unwrap(), vec![1, 2, 3]);
        let has_v4_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='artifact_ingests'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(has_v4_table, 0);
    }

    #[test]
    fn cancelling_v4_rolls_back_before_process_exit() {
        let connection = fresh();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..3] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }

        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel_during_update = cancelled.clone();
        let control = MigrationControl::new(
            cancelled,
            Arc::new(move |phase| {
                if phase == MigrationPhase::UpdatingConversations {
                    cancel_during_update.store(true, Ordering::Release);
                }
            }),
        );
        assert!(run_controlled(&connection, &control).is_err());

        assert_eq!(applied_versions(&connection).unwrap(), vec![1, 2, 3]);
        let has_v4_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='artifact_ingests'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(has_v4_table, 0);
    }

    #[test]
    fn insufficient_space_refuses_before_creating_a_database() {
        let root =
            std::env::temp_dir().join(format!("exec-migration-preflight-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("exec.db");

        let error = preflight_with_available_space(&database, 1).unwrap_err();
        assert!(matches!(
            error,
            MigrationPreflightError::InsufficientSpace { .. }
        ));
        assert!(!database.exists(), "preflight must not create SQLite files");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_current_database_does_not_require_migration_headroom() {
        let root =
            std::env::temp_dir().join(format!("exec-current-preflight-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("exec.db");
        let connection = Connection::open(&database).unwrap();
        run(&connection).unwrap();
        drop(connection);

        preflight_with_available_space(&database, 0).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn insufficient_space_leaves_an_existing_v3_database_unchanged() {
        let root = std::env::temp_dir().join(format!("exec-v3-preflight-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("exec.db");
        let connection = Connection::open(&database).unwrap();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..3] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }
        drop(connection);

        assert!(matches!(
            preflight_with_available_space(&database, 1),
            Err(MigrationPreflightError::InsufficientSpace { .. })
        ));
        let read_only =
            Connection::open_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(applied_versions(&read_only).unwrap(), vec![1, 2, 3]);
        let has_v4_table: i64 = read_only
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='artifact_ingests'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(has_v4_table, 0);
        drop(read_only);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "allocates a synthetic corpus; run explicitly for T2 migration evidence"]
    fn v4_migration_benchmark() {
        let target_mib: u64 = std::env::var("EXEC_MIGRATION_BENCHMARK_MIB")
            .expect("set EXEC_MIGRATION_BENCHMARK_MIB")
            .parse()
            .expect("benchmark size must be an integer");
        let rows: u64 = std::env::var("EXEC_MIGRATION_BENCHMARK_ROWS")
            .expect("set EXEC_MIGRATION_BENCHMARK_ROWS")
            .parse()
            .expect("benchmark row count must be an integer");
        let budget_seconds: f64 = std::env::var("EXEC_MIGRATION_BENCHMARK_BUDGET_SECONDS")
            .expect("set EXEC_MIGRATION_BENCHMARK_BUDGET_SECONDS")
            .parse()
            .expect("benchmark budget must be numeric");
        assert!(target_mib >= 16);
        assert!(rows > 0);

        let root = TemporaryDirectory::create("exec-v4-benchmark");
        let database = root.path().join("exec.db");
        let connection = Connection::open(&database).unwrap();
        connection.execute_batch(LEDGER_TABLE).unwrap();
        for migration in &MIGRATIONS[..3] {
            let transaction = connection.unchecked_transaction().unwrap();
            transaction.execute_batch(migration.sql).unwrap();
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, 0)",
                    [migration.version],
                )
                .unwrap();
            transaction.commit().unwrap();
        }
        connection
            .execute_batch(
                r#"
                PRAGMA journal_mode=DELETE;
                PRAGMA synchronous=OFF;
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','benchmark@example.com',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Benchmark','local','/tmp/benchmark','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
                ) VALUES('thread-1','repository-1','user-1','Benchmark',1,1,1,'main','/tmp/benchmark-thread');
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
                ) VALUES('conversation-1','thread-1','user-1','Benchmark','codex','generated',1,1);
                "#,
            )
            .unwrap();
        let target_bytes = target_mib.saturating_mul(1024 * 1024);
        let payload_bytes = target_bytes
            .checked_div(rows)
            .unwrap_or(0)
            .saturating_sub(320)
            .max(1);
        connection
            .execute(
                r#"
                WITH RECURSIVE generated(value) AS (
                  SELECT 1
                  UNION ALL
                  SELECT value + 1 FROM generated WHERE value < ?1
                )
                INSERT INTO conversation_items(
                  id,conversation_id,user_id,sequence,source,kind,content_origin,
                  payload_json,created_at
                )
                SELECT
                  printf('item-%012d', value), 'conversation-1', 'user-1', value,
                  'harness', 'activity', 'harness_generated', zeroblob(?2), 1
                FROM generated
                "#,
                rusqlite::params![rows, payload_bytes],
            )
            .unwrap();
        connection.execute_batch("PRAGMA optimize;").unwrap();
        drop(connection);

        let fixture_bytes = std::fs::metadata(&database).unwrap().len();
        assert!(
            fixture_bytes >= target_bytes.saturating_mul(9) / 10,
            "fixture is smaller than the requested design point"
        );
        let started = std::time::Instant::now();
        preflight(&database).unwrap();
        let preflight_elapsed = started.elapsed();
        let connection = Connection::open(&database).unwrap();
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .unwrap();
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .unwrap();
        connection
            .pragma_update(None, "synchronous", "FULL")
            .unwrap();
        connection
            .pragma_update(None, "wal_autocheckpoint", 0)
            .unwrap();
        let transaction = connection.unchecked_transaction().unwrap();
        transaction.execute_batch(MIGRATION_V4).unwrap();
        let schema_finished = started.elapsed();
        let schema_elapsed = schema_finished.saturating_sub(preflight_elapsed);
        let foreign_key_violations: i64 = transaction
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(foreign_key_violations, 0);
        let foreign_keys_finished = started.elapsed();
        let foreign_keys_elapsed = foreign_keys_finished.saturating_sub(schema_finished);
        validate_v4_structures(&transaction).unwrap();
        let validation_finished = started.elapsed();
        let validation_elapsed = validation_finished.saturating_sub(foreign_keys_finished);
        transaction
            .execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES(4, 0)",
                [],
            )
            .unwrap();
        transaction.commit().unwrap();
        let elapsed = started.elapsed();
        eprintln!(
            "v4 migration benchmark: rows={rows} fixture_bytes={fixture_bytes} preflight_ms={} schema_ms={} foreign_keys_ms={} validation_ms={} total_ms={}",
            preflight_elapsed.as_millis(),
            schema_elapsed.as_millis(),
            foreign_keys_elapsed.as_millis(),
            validation_elapsed.as_millis(),
            elapsed.as_millis(),
        );
        assert!(
            elapsed.as_secs_f64() <= budget_seconds,
            "migration took {:.3}s, budget is {budget_seconds:.3}s",
            elapsed.as_secs_f64()
        );
        drop(connection);
    }

    #[test]
    fn v53_drops_dead_mcp_tables() {
        let connection = fresh();
        run_through(&connection, 52).unwrap();
        let tables_before = table_names(&connection);
        assert!(tables_before.contains(&"mcp_integrations".to_string()));
        assert!(tables_before.contains(&"mcp_integration_secret_metadata".to_string()));
        assert!(tables_before.contains(&"mcp_integration_test_results".to_string()));
        assert!(tables_before.contains(&"mcp_delivery_settings".to_string()));
        assert!(tables_before.contains(&"mcp_delivery_audit".to_string()));
        assert!(tables_before.contains(&"mcp_secret_write_intents".to_string()));

        run_through(&connection, 53).unwrap();
        let tables_after = table_names(&connection);
        assert!(!tables_after.contains(&"mcp_integrations".to_string()));
        assert!(!tables_after.contains(&"mcp_integration_secret_metadata".to_string()));
        assert!(!tables_after.contains(&"mcp_integration_test_results".to_string()));
        assert!(!tables_after.contains(&"mcp_delivery_settings".to_string()));
        assert!(!tables_after.contains(&"mcp_delivery_audit".to_string()));
        assert!(!tables_after.contains(&"mcp_secret_write_intents".to_string()));
    }

    #[test]
    fn v55_retires_plan_storage_without_erasing_generic_goal_run_state() {
        let connection = fresh();
        run_through(&connection, 54).unwrap();
        connection
            .execute_batch(
                r#"
                INSERT INTO users(id,email,updated_at,last_seen_at)
                  VALUES('user-1','person@example.test',1,1);
                INSERT INTO repositories(
                  id,user_id,name,origin,path,base_branch,created_at,updated_at
                ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
                INSERT INTO threads(
                  id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
                ) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','/tmp/thread');
                INSERT INTO conversations(
                  id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at
                ) VALUES('conversation-1','thread-1','user-1','Thread','codex','generated',1,1);
                INSERT INTO goals(
                  id,user_id,organization_id,repository_id,slug,key,title,objective,origin,plan_id,
                  priority,created_at_ms,updated_at_ms
                ) VALUES(
                  'goal-1','user-1','','repository-1','goal-1','EXE-1','Keep this Goal',
                  'Preserve generic Goal state.','plan','plan-1','none',1,1
                );
                INSERT INTO runs(
                  id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
                  parent_conversation_id,phase,brief_snapshot,plan_revision_id,max_run_seconds,
                  report_timestamp_ms,created_at_ms,updated_at_ms,goal_version
                ) VALUES(
                  'run-1','goal-1','user-1','','repository-1',1,'plan','thread-1',
                  'conversation-1','planning','Keep the generic planning phase.','revision-1',60,1,1,1,1
                );
                INSERT INTO orchestration_workers(
                  id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                  current_generation,exec_task_id,created_at_ms,updated_at_ms
                ) VALUES(
                  'worker-1','run-1','worker','Worker',0,'read_only','Work','Do work.',
                  'active',1,'task-1',1,1
                );
                INSERT INTO orchestration_queued_requests(
                  queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,
                  exec_task_id,created_at_ms
                ) VALUES('queue-1','user-1','thread-1','conversation-1','worker','Do work.','Work','task-1',1);
                INSERT INTO orchestration_plan_decisions(
                  run_id,plan_id,decision,decided_by,decided_at_ms
                ) VALUES('run-1','plan-1','confirmed','user',1);
                INSERT INTO plan_drafts(user_id,plan_id,body,digest,updated_at)
                  VALUES('user-1','plan-1','draft','digest',1);
                INSERT INTO local_plan_revisions(
                  user_id,plan_id,revision_id,aggregate_digest,tree_hash,documents_json,
                  sub_plans_json,working_tree_dirty,created_at
                ) VALUES('user-1','plan-1','revision-1','digest','tree','[]','[]',0,1);
                INSERT INTO review_batch_operations(
                  operation_id,requested_batch_id,user_id,scope,scope_id,request_hash,phase,created_at
                ) VALUES
                  ('plan-operation','plan-batch','user-1','plan','plan-1','hash-plan','requested',1),
                  ('workspace-operation','workspace-batch','user-1','workspace','thread-1','hash-workspace','requested',1);
                INSERT INTO review_run_operations(
                  run_id,batch_id,user_id,scope,scope_id,reviewer_order,output_path_relative,
                  process_epoch,created_at
                ) VALUES
                  ('plan-review','plan-batch','user-1','plan','plan-1',0,'result.json','epoch',1),
                  ('workspace-review','workspace-batch','user-1','workspace','thread-1',0,'result.json','epoch',1);
                "#,
            )
            .unwrap();

        run_through(&connection, 55).unwrap();

        let retained: (String, String, String) = connection
            .query_row(
                "SELECT goal.origin,run.trigger,run.phase
                 FROM goals AS goal JOIN runs AS run ON run.goal_id=goal.id
                 WHERE goal.id='goal-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(retained, ("plan".into(), "plan".into(), "planning".into()));

        for (table, column) in [
            ("goals", "plan_id"),
            ("runs", "plan_revision_id"),
            ("orchestration_workers", "exec_task_id"),
            ("orchestration_queued_requests", "exec_task_id"),
        ] {
            let query = format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name=?1");
            let count: i64 = connection
                .query_row(&query, [column], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table}.{column} must be retired");
        }
        for table in [
            "orchestration_plan_decisions",
            "plan_drafts",
            "local_plan_revisions",
        ] {
            let count: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 0, "{table} must be retired");
        }
        let workspace_batches: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM review_batch_operations WHERE scope='workspace'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let plan_batches: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM review_batch_operations WHERE scope='plan'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(workspace_batches, 1);
        assert_eq!(plan_batches, 0);
    }

    #[test]
    fn v59_drops_the_goal_upload_queue_with_its_pending_rows() {
        let connection = fresh();
        run_through(&connection, 58).unwrap();
        connection
            .execute_batch(
                "INSERT INTO goal_projection_outbox(
                   target_kind,target_id,serial_key,user_id,organization_id,goal_id,payload,
                   payload_version,state,not_before_ms,created_at_ms,updated_at_ms)
                 VALUES('goal','goal-1','goal-1','user-1','org_1','goal-1','{}',1,'pending',1,1,1);",
            )
            .unwrap();
        run_through(&connection, 59).unwrap();
        let tables: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name LIKE 'goal_projection_outbox%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tables, 0, "the table and both indexes are gone");
    }

    #[test]
    fn v60_drops_every_table_of_the_retired_review_system_with_its_rows() {
        let connection = fresh();
        run_through(&connection, 59).unwrap();
        connection
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/x','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
                 INSERT INTO workspace_review_batches(id,user_id,thread_id,repository_id,base_commit,head_commit,tree_oid,changed_file_count,created_at)
                   VALUES('batch-1','user-1','thread-1','repo-1','a','b','c',1,1);
                 INSERT INTO workspace_review_runs(id,batch_id,harness_id,model_id,reviewer_order,comment_limit,state)
                   VALUES('run-1','batch-1','codex','gpt',0,10,'queued');
                 INSERT INTO workspace_review_comments(id,run_id,severity,title,body,created_at)
                   VALUES('comment-1','run-1','high','T','B',1);",
            )
            .unwrap();
        run_through(&connection, 60).unwrap();
        let remaining: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE name LIKE '%review_batch%' OR name LIKE '%review_run%'
                    OR name LIKE 'workspace_review%' OR name LIKE 'review_provider%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0, "every table and index is gone");
        let threads: i64 = connection
            .query_row("SELECT COUNT(*) FROM threads", [], |row| row.get(0))
            .unwrap();
        assert_eq!(threads, 1, "the workspaces the reviews were about remain");
    }

    #[test]
    fn v58_adds_an_empty_plan_folder_to_existing_goals() {
        let connection = fresh();
        run_through(&connection, 57).unwrap();
        let before: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('goals') WHERE name='plan_folder'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(before, 0, "V57 must stay as originally applied");
        run_through(&connection, 58).unwrap();
        let (column, nullable): (i64, i64) = connection
            .query_row(
                "SELECT COUNT(*), MIN(\"notnull\" = 0) FROM pragma_table_info('goals') WHERE name='plan_folder'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((column, nullable), (1, 1));
    }

    #[test]
    fn v57_adds_project_id_to_an_outbox_that_already_exists() {
        let connection = fresh();
        run_through(&connection, 56).unwrap();
        let before: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('memory_ingest_outbox') WHERE name='project_id'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(before, 0, "V56 must stay as originally applied");
        run_through(&connection, 57).unwrap();
        connection
            .execute(
                "INSERT INTO memory_ingest_outbox (id, harness_id, native_session_id, project_id, event_kind, payload_json, enqueued_at) VALUES ('a','pi','s','p','e','{}',1)",
                [],
            )
            .unwrap();
    }

    #[test]
    fn v56_creates_memory_ingest_outbox_table() {
        let connection = fresh();
        run_through(&connection, 56).unwrap();
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='memory_ingest_outbox'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "memory_ingest_outbox table must exist after v56");
    }

    #[test]
    #[should_panic(expected = "contiguous and ascending")]
    fn a_malformed_migration_list_fails_loudly() {
        let broken = [Migration {
            version: 2,
            sql: "",
            suspends_foreign_keys: false,
        }];
        for (index, migration) in broken.iter().enumerate() {
            assert_eq!(
                migration.version,
                index as i64 + 1,
                "migration list must be contiguous and ascending from 1"
            );
        }
    }
}
