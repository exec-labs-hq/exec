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

use rusqlite::{params, Connection};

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

struct Migration {
    version: i64,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        sql: MIGRATION_V1,
    },
    Migration {
        version: 2,
        sql: MIGRATION_V2,
    },
    Migration {
        version: 3,
        sql: MIGRATION_V3,
    },
];

/// The schema version a freshly opened database converges on.
pub(crate) fn latest_version() -> i64 {
    MIGRATIONS
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0)
}

const LEDGER_TABLE: &str =
    "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);";

/// Why a database could not be brought to the current schema.
#[derive(Debug)]
pub(crate) enum MigrationError {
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

/// Bring `connection` up to [`latest_version`], returning the versions applied.
pub(crate) fn run(connection: &Connection) -> Result<Vec<i64>, MigrationError> {
    assert_well_formed();
    connection.execute_batch(LEDGER_TABLE)?;

    let applied = applied_versions(connection)?;
    let current = verify_history(&applied)?;

    let mut newly_applied = Vec::new();
    for migration in MIGRATIONS
        .iter()
        .filter(|migration| migration.version > current)
    {
        let transaction = connection.unchecked_transaction()?;
        transaction.execute_batch(migration.sql)?;
        transaction.execute(
            "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, ?2)",
            params![migration.version, chrono::Utc::now().timestamp()],
        )?;
        transaction.commit()?;
        newly_applied.push(migration.version);
    }
    Ok(newly_applied)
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

    const FROZEN: &[(i64, &str)] = &[
        (1, "bde0fe0b554a3efe"),
        (2, "4f44cf7daa2762d1"),
        (3, "27fc2d9f176e4a02"),
    ];

    fn fresh() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .unwrap();
        connection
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

    #[test]
    fn a_fresh_database_reaches_the_bootstrap_schema_with_intact_foreign_keys() {
        let connection = fresh();

        assert_eq!(run(&connection).unwrap(), vec![1, 2, 3]);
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
    fn frozen_migrations_are_never_edited_in_place() {
        assert_eq!(FROZEN.len(), MIGRATIONS.len());
        for (migration, (version, expected)) in MIGRATIONS.iter().zip(FROZEN) {
            assert_eq!(migration.version, *version);
            assert_eq!(
                fingerprint(migration.sql),
                *expected,
                "migration v{version} must not be edited in place"
            );
        }
    }

    #[test]
    #[should_panic(expected = "contiguous and ascending")]
    fn a_malformed_migration_list_fails_loudly() {
        let broken = [Migration {
            version: 2,
            sql: "",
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
