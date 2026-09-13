use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) mod artifacts;
pub use artifacts::ItemArtifactSummary;
pub(crate) mod backup;
pub(crate) mod conversations;
pub(crate) mod data_collection;
pub(crate) mod integrity;
pub(crate) mod ledger;
pub(crate) mod lifecycle;
pub(crate) mod loops;
pub(crate) mod migrations;
pub(crate) mod notifications;
pub(crate) mod reviews;
pub(crate) mod tasks;

/// One row of `terminal_agent_definitions`, exactly as stored.
///
/// This is a storage record, not a domain type and not a renderer type. Argv
/// tokens stay JSON-encoded here so the store never becomes a place where the
/// launch contract can be reinterpreted; `terminal_agents` owns decoding them
/// back into a validated `Vec<String>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredTerminalAgent {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub program: String,
    pub launch_args_json: String,
    pub probe_args_json: String,
    pub enabled: bool,
    pub verified_at: Option<i64>,
    pub verified_version: Option<String>,
    pub schema_version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub id: String,
    pub name: String,
    pub path: String,
    pub base_branch: String,
    pub origin: String,
    pub remote_url: Option<String>,
    pub color: Option<String>,
    pub avatar_url: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub repository_id: Option<String>,
    pub kind: ThreadKind,
    pub title: String,
    pub branch: String,
    pub worktree_path: String,
    pub last_active: i64,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub state: String,
    pub archive_commit: Option<String>,
    pub archived_at: Option<i64>,
}

/// Per-user, device-local location of a cloud plan's materialized worktree.
/// This contains no organization content and is never sent to the API.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanWorktreeBinding {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanDraft {
    pub plan_id: String,
    pub body: String,
    pub digest: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalPlanRevision {
    pub revision_id: String,
    pub aggregate_digest: String,
    pub tree_hash: String,
    pub documents_json: String,
    pub sub_plans_json: String,
    pub base_branch: Option<String>,
    pub base_commit: Option<String>,
    pub planned_against_commit: Option<String>,
    pub working_tree_dirty: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct RelocatableArtifact {
    pub id: String,
    pub conversation_id: String,
    pub sha256: String,
    pub storage_path: String,
    pub media_type: String,
    pub label: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct LegacyPlanScope {
    pub user_id: String,
    pub plan_id: String,
    pub worktree_path: String,
    pub repository_path: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ManagedWorktreePath {
    pub user_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub repository: Repository,
    pub retired: bool,
}

/// Per-user, device-local association between one cloud plan and its visible
/// implementation workspace. This is intentionally separate from both the
/// editable plan worktree binding and the private planning scope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanImplementationWorktree {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub confirmed_plan_revision_id: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Why an implementation-worktree claim was not admitted.
///
/// The caller needs to distinguish an expected competing active claim from a
/// store failure. Collapsing those states makes an infrastructure fault look
/// like user work exists when it may not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanImplementationWorktreeClaimError {
    Conflict,
    ThreadUnavailable,
    Internal,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThreadKind {
    Repository,
    Task,
}

impl ThreadKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Repository => "repository",
            Self::Task => "task",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStore {
    pub version: i64,
    pub repositories: Vec<Repository>,
    pub threads: Vec<Thread>,
}

/// One data-driven model selection (feature 2026-07-27, T6.D).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: String,
    pub purpose: String,
    pub tier: String,
    pub provider: String,
    pub model_id: String,
    pub params_json: String,
    pub is_default: bool,
}

/// One usage record in the local outbox (feature 2026-07-27, T5.E).
///
/// The local row is written first so usage survives an offline session.
/// `synced_at` is null until the reconciler drains it to Postgres with
/// `ON CONFLICT (request_id) DO NOTHING` so a retry never double-bills.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewUsageEvent<'a> {
    pub id: &'a str,
    pub request_id: &'a str,
    pub user_id: &'a str,
    /// The organization active when this usage occurred. Recorded at creation
    /// and never rewritten, so switching Workspaces cannot re-attribute history.
    pub organization_id: Option<&'a str>,
    pub thread_id: Option<&'a str>,
    pub realtime_session_id: Option<&'a str>,
    pub capability: &'a str,
    pub path: &'a str,
    pub provider: &'a str,
    pub model_requested: &'a str,
    pub model_resolved: &'a str,
    pub status: &'a str,
    pub cost_source: &'a str,
    pub cost_accuracy: &'a str,
    pub cost_status: &'a str,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_read_tokens: i64,
    pub audio_input_tokens: i64,
    pub audio_output_tokens: i64,
    pub total_tokens: i64,
    pub audio_input_ms: i64,
    pub audio_output_ms: i64,
    pub total_cost_usd: &'a str,
    pub now: i64,
    pub synced_at: Option<i64>,
}

/// A realtime session to open, with optional lineage to its predecessor
/// (feature 2026-07-27, T11). Wired to the rollover manager during the T8
/// voxSession cutover; the durable writer lands here first, under test.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewRealtimeSession<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
    pub voice: &'a str,
    pub predecessor_id: Option<&'a str>,
    pub surface: &'a str,
    pub started_at: i64,
}

/// One drain batch: the organization that owned the usage when it happened,
/// and the events belonging to that owner. `None` is pre-organization history.
pub type UsageBatch = (Option<String>, Vec<PendingUsageEvent>);

/// An unsynced usage row awaiting reconciliation to the server.
#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingUsageEvent {
    pub request_id: String,
    pub provider: String,
    pub model_requested: String,
    pub model_resolved: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_read_tokens: i64,
    pub audio_input_tokens: i64,
    pub audio_output_tokens: i64,
    pub total_tokens: i64,
    pub audio_input_ms: i64,
    pub audio_output_ms: i64,
    pub total_cost_usd: String,
    pub created_at: i64,
}

/// The desktop host is the sole SQLite writer. A mutex gives Tauri commands a
/// small, explicit serialization point while WAL keeps read transactions cheap.
pub struct Store {
    connection: Mutex<Connection>,
}

#[derive(Debug)]
pub(crate) enum StoreOpenError {
    Preflight(migrations::MigrationPreflightError),
    Database(String),
    Io(std::io::Error),
}

impl std::fmt::Display for StoreOpenError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Preflight(error) => write!(formatter, "{error}"),
            Self::Database(_) | Self::Io(_) => {
                write!(formatter, "Exec could not update its local data.")
            }
        }
    }
}

impl std::error::Error for StoreOpenError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Preflight(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Database(_) => None,
        }
    }
}

impl StoreOpenError {
    pub(crate) fn diagnostic(&self) -> String {
        match self {
            Self::Preflight(error) => format!("preflight: {error:?}"),
            Self::Database(error) => format!("database: {error}"),
            Self::Io(error) => format!("filesystem: {error}"),
        }
    }
}

impl Store {
    /// Take the database lock. The one door to the local database.
    ///
    /// A poisoned lock means a previous holder panicked mid-transaction, so the
    /// only safe answer is to refuse rather than to reason about what it left
    /// behind.
    ///
    /// This does not reduce contention and is not a performance measure: it is
    /// the same mutex, taken the same way. What it buys is that the refusal is
    /// worded once. Callers hold the guard for a short, IO-free transaction and
    /// drop it; anything slow - Git, the filesystem, the network - happens after
    /// the guard is gone, which is the actual protection against a stalled UI.
    pub(crate) fn lock_connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())
    }

    /// Collapse the write-ahead log back into the main database on shutdown.
    ///
    /// `wal_autocheckpoint` is deliberately `0` (see `from_connection_controlled`),
    /// so the `-wal` file only ever grows for the process lifetime and is only
    /// ever collapsed here. This is housekeeping, not durability: `synchronous =
    /// FULL` already makes every commit crash-safe, so a skipped or incomplete
    /// checkpoint loses nothing - the next launch recovers the `-wal` on open.
    /// What it buys is a clean quit that truncates `-wal` to zero bytes and lets
    /// SQLite release the `-shm` shared-memory file instead of leaving both on
    /// disk until the next startup.
    ///
    /// This runs on the event loop during `RunEvent::Exit`, so it is strictly
    /// bounded and never stalls teardown. It waits briefly for any in-flight
    /// write to release the connection lock, then gives up. A poisoned lock -
    /// a prior holder that panicked mid-transaction - is left untouched.
    pub fn checkpoint_wal_for_shutdown(&self) {
        const LOCK_WAIT: std::time::Duration = std::time::Duration::from_millis(500);
        let deadline = std::time::Instant::now() + LOCK_WAIT;
        let connection = loop {
            match self.connection.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    eprintln!("[store] shutdown WAL checkpoint skipped: store lock poisoned");
                    return;
                }
                Err(std::sync::TryLockError::WouldBlock) => {
                    if std::time::Instant::now() >= deadline {
                        eprintln!("[store] shutdown WAL checkpoint skipped: writer still active");
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
        };
        // `PRAGMA wal_checkpoint(TRUNCATE)` returns `(busy, log, checkpointed)`;
        // a `busy` of `0` means the log was fully reclaimed and truncated.
        match connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            row.get::<_, i64>(0)
        }) {
            Ok(0) => {}
            Ok(_) => eprintln!("[store] shutdown WAL checkpoint incomplete: log still in use"),
            Err(error) => eprintln!("[store] shutdown WAL checkpoint failed: {error}"),
        }
    }

    pub(crate) fn requires_upgrade(
        path: &Path,
    ) -> Result<bool, migrations::MigrationPreflightError> {
        migrations::requires_upgrade(path)
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        migrations::preflight(path).map_err(|error| error.to_string())?;
        let connection = Connection::open(path).map_err(db_error)?;
        Self::from_connection(connection)
    }

    pub(crate) fn open_controlled(
        path: &Path,
        control: &migrations::MigrationControl,
    ) -> Result<Self, StoreOpenError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(StoreOpenError::Io)?;
        }
        migrations::preflight_controlled(path, control).map_err(StoreOpenError::Preflight)?;
        let connection =
            Connection::open(path).map_err(|error| StoreOpenError::Database(db_error(error)))?;
        Self::from_connection_controlled(connection, Some(control))
            .map_err(StoreOpenError::Database)
    }

    #[cfg(test)]
    pub(crate) fn open_in_memory() -> Result<Self, String> {
        Self::from_connection(Connection::open_in_memory().map_err(db_error)?)
    }

    fn from_connection(connection: Connection) -> Result<Self, String> {
        Self::from_connection_controlled(connection, None)
    }

    fn from_connection_controlled(
        connection: Connection,
        control: Option<&migrations::MigrationControl>,
    ) -> Result<Self, String> {
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "synchronous", "FULL")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "wal_autocheckpoint", 0)
            .map_err(db_error)?;
        match control {
            Some(control) => migrations::run_controlled(&connection, control),
            None => migrations::run(&connection),
        }
        .map_err(|error| error.to_string())?;

        let store = Self {
            connection: Mutex::new(connection),
        };
        // Data-driven model selection (T6.D): built-in defaults exist from the
        // first boot so resolution never falls back to a compile-time enum.
        store.seed_default_model_profiles()?;
        Ok(store)
    }

    pub fn upsert_user(&self, user: &crate::auth::PublicUser) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "INSERT INTO users( \
                   id,email,email_verified,display_name,given_name,family_name,avatar_url,updated_at,last_seen_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) \
                 ON CONFLICT(id) DO UPDATE SET \
                   email=excluded.email,email_verified=excluded.email_verified, \
                   display_name=excluded.display_name,given_name=excluded.given_name, \
                   family_name=excluded.family_name,avatar_url=excluded.avatar_url, \
                   updated_at=excluded.updated_at,last_seen_at=excluded.last_seen_at",
                params![
                    user.id,
                    user.email,
                    user.email_verified,
                    user.display_name,
                    user.given_name,
                    user.family_name,
                    user.avatar_url,
                    now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Return the current user's explicit harness executable overrides.
    ///
    /// The map is intentionally sparse: absent means use the platform PATH.
    /// Paths are local-machine preferences, not portable workspace data.
    pub fn harness_executable_paths(
        &self,
        user_id: &str,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id, executable_path FROM harness_installations \
                 WHERE user_id=?1 AND executable_path IS NOT NULL",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([user_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_error)?
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }

    /// Return the harnesses the user explicitly enabled on this machine.
    ///
    /// Installation detection remains runtime truth. This preference only
    /// decides whether an otherwise ready harness may appear in the composer.
    pub fn enabled_harness_ids(
        &self,
        user_id: &str,
    ) -> Result<std::collections::HashSet<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id FROM harness_enablements \
                 WHERE user_id=?1 AND enabled=1",
            )
            .map_err(db_error)?;
        let enabled = statement
            .query_map([user_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<std::collections::HashSet<_>, _>>()
            .map_err(db_error)?;
        Ok(enabled)
    }

    /// Persist the user's explicit composer visibility choice without touching
    /// executable overrides or any vendor-owned configuration.
    pub fn set_harness_enabled(
        &self,
        user_id: &str,
        harness_id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO harness_enablements(user_id,harness_id,enabled,updated_at) \
                 VALUES(?1,?2,?3,?4) \
                 ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                   enabled=excluded.enabled, updated_at=excluded.updated_at",
                params![user_id, harness_id, i64::from(enabled), now],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Persist or clear one explicit executable override.
    ///
    /// A `None` value removes the row rather than recording an ambiguous empty
    /// path, so all callers get the simple invariant "row exists means custom".
    pub fn set_harness_executable_path(
        &self,
        user_id: &str,
        harness_id: &str,
        executable_path: Option<&str>,
        now: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        if let Some(executable_path) = executable_path {
            connection
                .execute(
                    "INSERT INTO harness_installations(user_id,harness_id,executable_path,updated_at) \
                     VALUES(?1,?2,?3,?4) \
                     ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                       executable_path=excluded.executable_path, updated_at=excluded.updated_at",
                    params![user_id, harness_id, executable_path, now],
                )
                .map_err(db_error)?;
        } else {
            connection
                .execute(
                    "DELETE FROM harness_installations WHERE user_id=?1 AND harness_id=?2",
                    params![user_id, harness_id],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Custom Terminal agent definitions
    //
    // Curated Terminal agents are compiled into the application and are never
    // stored here. These rows are only a person's own CLI definitions.
    // -----------------------------------------------------------------------

    /// Every custom Terminal agent this user has defined, ordered for display.
    pub fn terminal_agent_definitions(
        &self,
        user_id: &str,
    ) -> Result<Vec<StoredTerminalAgent>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id, label, description, program, launch_args, probe_args, enabled, \
                        verified_at, verified_version, schema_version, created_at, updated_at \
                 FROM terminal_agent_definitions WHERE user_id=?1 \
                 ORDER BY label COLLATE NOCASE ASC, id ASC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([user_id], |row| {
                Ok(StoredTerminalAgent {
                    id: row.get(0)?,
                    label: row.get(1)?,
                    description: row.get(2)?,
                    program: row.get(3)?,
                    launch_args_json: row.get(4)?,
                    probe_args_json: row.get(5)?,
                    enabled: row.get::<_, i64>(6)? != 0,
                    verified_at: row.get(7)?,
                    verified_version: row.get(8)?,
                    schema_version: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    /// One custom Terminal agent, scoped to its owner.
    ///
    /// The user scope is part of the lookup rather than a check afterwards, so
    /// there is no shape of this call that can read another account's row.
    pub fn terminal_agent_definition(
        &self,
        user_id: &str,
        id: &str,
    ) -> Result<Option<StoredTerminalAgent>, String> {
        Ok(self
            .terminal_agent_definitions(user_id)?
            .into_iter()
            .find(|definition| definition.id == id))
    }

    /// Insert or replace one custom Terminal agent.
    ///
    /// Callers must have completed a successful probe first: `verified_at` and
    /// `verified_version` describe the exact program and argv being written, and
    /// the launch path refuses to start a definition that has neither.
    pub fn upsert_terminal_agent_definition(
        &self,
        user_id: &str,
        definition: &StoredTerminalAgent,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO terminal_agent_definitions( \
                   user_id,id,label,description,program,launch_args,probe_args,enabled, \
                   verified_at,verified_version,schema_version,created_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) \
                 ON CONFLICT(user_id,id) DO UPDATE SET \
                   label=excluded.label, \
                   description=excluded.description, \
                   program=excluded.program, \
                   launch_args=excluded.launch_args, \
                   probe_args=excluded.probe_args, \
                   enabled=excluded.enabled, \
                   verified_at=excluded.verified_at, \
                   verified_version=excluded.verified_version, \
                   schema_version=excluded.schema_version, \
                   updated_at=excluded.updated_at",
                params![
                    user_id,
                    definition.id,
                    definition.label,
                    definition.description,
                    definition.program,
                    definition.launch_args_json,
                    definition.probe_args_json,
                    i64::from(definition.enabled),
                    definition.verified_at,
                    definition.verified_version,
                    definition.schema_version,
                    definition.created_at,
                    definition.updated_at,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Remove one custom Terminal agent. Returns whether a row was deleted.
    pub fn delete_terminal_agent_definition(
        &self,
        user_id: &str,
        id: &str,
    ) -> Result<bool, String> {
        let removed = self
            .lock_connection()?
            .execute(
                "DELETE FROM terminal_agent_definitions WHERE user_id=?1 AND id=?2",
                params![user_id, id],
            )
            .map_err(db_error)?;
        Ok(removed > 0)
    }

    /// Flip enablement without touching verification or launch configuration.
    pub fn set_terminal_agent_definition_enabled(
        &self,
        user_id: &str,
        id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<bool, String> {
        let updated = self
            .lock_connection()?
            .execute(
                "UPDATE terminal_agent_definitions SET enabled=?3, updated_at=?4 \
                 WHERE user_id=?1 AND id=?2",
                params![user_id, id, i64::from(enabled), now],
            )
            .map_err(db_error)?;
        Ok(updated > 0)
    }

    // Example: T4 registers `/Users/me/code/exec`, then persists that absolute
    // path here. The path is machine-local; sync copies only portable metadata.
    pub fn insert_repository(&self, user_id: &str, repository: &Repository) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO repositories( \
                   id,user_id,name,remote_url,origin,color,avatar_url,created_at,updated_at,path,base_branch \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![
                    repository.id,
                    user_id,
                    repository.name,
                    repository.remote_url,
                    repository.origin,
                    repository.color,
                    repository.avatar_url,
                    repository.created_at,
                    repository.updated_at,
                    repository.path,
                    repository.base_branch
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_thread(&self, user_id: &str, thread: &Thread) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,branch,worktree_path,state,archive_commit,archived_at,kind \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
                params![
                    thread.id,
                    thread.repository_id,
                    user_id,
                    thread.title,
                    thread.pinned,
                    thread.last_active,
                    thread.created_at,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.state,
                    thread.archive_commit,
                    thread.archived_at,
                    thread.kind.as_str(),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Record a Thread whose row may already exist, re-pointing it at the
    /// workspace that exists now.
    ///
    /// A Loop Run's Thread id is derived from the Run id, so a retry after an
    /// interrupted attempt addresses the same row. If the worktree it named was
    /// deleted and rebuilt, the row has to follow it: leaving the old branch and
    /// path in place would point a person at a directory that is not there.
    pub fn upsert_thread(&self, user_id: &str, thread: &Thread) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE threads SET repository_id = ?2, title = ?3, last_active = ?4, \
                   updated_at = ?5, branch = ?6, worktree_path = ?7, state = ?8, \
                   archive_commit = NULL, archived_at = NULL, deleted_at = NULL, kind = ?9 \
                 WHERE id = ?1 AND user_id = ?10",
                params![
                    thread.id,
                    thread.repository_id,
                    thread.title,
                    thread.last_active,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.state,
                    thread.kind.as_str(),
                    user_id,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Seed the built-in default model profiles if none exist yet. Idempotent:
    /// safe to call on every boot. Built-ins are user_id NULL.
    pub fn seed_default_model_profiles(&self) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self.lock_connection()?;
        let realtime_model = std::env::var("EXEC_REALTIME_MODEL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "gpt-realtime".to_string());
        let realtime_voice = std::env::var("EXEC_REALTIME_VOICE")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "ash".to_string());
        let voice_params =
            serde_json::json!({"voice": realtime_voice, "effort": "low"}).to_string();
        // (purpose, tier, provider, model_id, params_json, is_default)
        let builtins: Vec<(&str, &str, &str, String, String, i64)> = vec![
            ("voice", "fast", "openai", realtime_model, voice_params, 1),
            (
                "agent",
                "fast",
                "anthropic",
                "claude-haiku-4-5".to_string(),
                "{}".to_string(),
                0,
            ),
            (
                "agent",
                "balanced",
                "anthropic",
                "claude-sonnet-4-6".to_string(),
                "{}".to_string(),
                1,
            ),
            (
                "agent",
                "powerful",
                "anthropic",
                "claude-opus-4-6".to_string(),
                "{}".to_string(),
                0,
            ),
        ];
        for (purpose, tier, provider, model_id, params, is_default) in builtins {
            connection
                .execute(
                    "INSERT INTO model_profiles( \
                       id,user_id,purpose,tier,provider,model_id,params_json,is_default, \
                       created_at,updated_at \
                     ) VALUES(?1,NULL,?2,?3,?4,?5,?6,?7,?8,?8) \
                     ON CONFLICT(id) DO NOTHING",
                    params![
                        format!("builtin:{purpose}:{tier}"),
                        purpose,
                        tier,
                        provider,
                        model_id,
                        params,
                        is_default,
                        now,
                    ],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Resolve the default model for a purpose: the user's default if set,
    /// otherwise the built-in. Returns None if neither exists.
    /// Consumed by the realtime host and worker router as they migrate off the
    /// config enums (T7/T13); the durable resolution lands here first.
    pub fn default_model_profile(
        &self,
        user_id: &str,
        purpose: &str,
    ) -> Result<Option<ModelProfile>, String> {
        let connection = self.lock_connection()?;
        // Prefer a user-owned default, fall back to the built-in (user_id NULL).
        connection
            .query_row(
                "SELECT id,purpose,tier,provider,model_id,params_json,is_default \
                 FROM model_profiles \
                 WHERE purpose=?1 AND is_default=1 AND deleted_at IS NULL \
                   AND (user_id=?2 OR user_id IS NULL) \
                 ORDER BY user_id IS NULL LIMIT 1",
                params![purpose, user_id],
                |row| {
                    Ok(ModelProfile {
                        id: row.get(0)?,
                        purpose: row.get(1)?,
                        tier: row.get(2)?,
                        provider: row.get(3)?,
                        model_id: row.get(4)?,
                        params_json: row.get(5)?,
                        is_default: row.get::<_, i64>(6)? != 0,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Open a realtime session row and, when it continues a prior session,
    /// record the lineage link (feature 2026-07-27, T11). This is the writer the
    /// `realtime_sessions` table (T5.A) was created for: the rollover manager
    /// emits one of these per session so a multi-hour conversation is a single
    /// auditable chain. Idempotent on the session id.
    #[allow(dead_code)]
    pub fn insert_realtime_session(&self, session: NewRealtimeSession<'_>) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO realtime_sessions( \
                   id,conversation_id,user_id,provider,model,voice,predecessor_id,surface,started_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) \
                 ON CONFLICT(id) DO NOTHING",
                params![
                    session.id,
                    session.conversation_id,
                    session.user_id,
                    session.provider,
                    session.model,
                    session.voice,
                    session.predecessor_id,
                    session.surface,
                    session.started_at,
                ],
            )
            .map_err(|error| parented_db_error(error, "conversation", session.conversation_id))?;
        Ok(())
    }

    /// Close a realtime session with the reason it ended. Only sets the end
    /// fields once, so a redelivered close does not overwrite the first reason.
    #[allow(dead_code)]
    pub fn end_realtime_session(
        &self,
        id: &str,
        reason: &str,
        ended_at: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE realtime_sessions SET ended_at=?2, end_reason=?3 \
                 WHERE id=?1 AND ended_at IS NULL",
                params![id, ended_at, reason],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Record one usage event into the local outbox. Idempotent on request_id:
    /// a re-record after a server write succeeded must not create a duplicate.
    #[allow(dead_code)]
    pub fn record_usage_event(&self, usage: NewUsageEvent<'_>) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO usage_events( \
                   id,request_id,user_id,organization_id,thread_id,realtime_session_id,capability,path,provider, \
                   model_requested,model_resolved,status,input_tokens,output_tokens, \
                   cached_read_tokens,audio_input_tokens,audio_output_tokens,total_tokens, \
                   audio_input_ms,audio_output_ms,cost_source,cost_accuracy,cost_status, \
                   total_cost_usd,created_at,updated_at,synced_at \
                 ) VALUES(?1,?2,?3,?26,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?24,?25) \
                 ON CONFLICT(request_id) DO NOTHING",
                params![
                    usage.id,
                    usage.request_id,
                    usage.user_id,
                    usage.thread_id,
                    usage.realtime_session_id,
                    usage.capability,
                    usage.path,
                    usage.provider,
                    usage.model_requested,
                    usage.model_resolved,
                    usage.status,
                    usage.input_tokens,
                    usage.output_tokens,
                    usage.cached_read_tokens,
                    usage.audio_input_tokens,
                    usage.audio_output_tokens,
                    usage.total_tokens,
                    usage.audio_input_ms,
                    usage.audio_output_ms,
                    usage.cost_source,
                    usage.cost_accuracy,
                    usage.cost_status,
                    usage.total_cost_usd,
                    usage.now,
                    usage.synced_at,
                    usage.organization_id,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// The next batch of unsynced usage, grouped by the organization that owned
    /// it when it happened.
    ///
    /// Grouping is the point: the drain must post each event to the
    /// organization that was active at capture time, so it selects the oldest
    /// pending event's owner and returns only that owner's events. `None` means
    /// pre-organization history, which still uses the legacy user-scoped route.
    ///
    /// Events retired with `unsendable_reason` are excluded so a permanently
    /// rejected event can never wedge the drain behind it.
    #[allow(dead_code)]
    pub fn next_unsynced_usage_batch(&self, limit: i64) -> Result<Option<UsageBatch>, String> {
        let connection = self.lock_connection()?;
        let owner: Option<Option<String>> = connection
            .query_row(
                "SELECT organization_id FROM usage_events \
                 WHERE synced_at IS NULL AND unsendable_reason IS NULL \
                 ORDER BY created_at, request_id LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(owner) = owner else {
            return Ok(None);
        };
        let mut statement = connection
            .prepare(
                "SELECT request_id,provider,model_requested,model_resolved, \
                        input_tokens,output_tokens,cached_read_tokens,audio_input_tokens, \
                        audio_output_tokens,total_tokens,audio_input_ms,audio_output_ms, \
                        total_cost_usd,created_at \
                 FROM usage_events \
                 WHERE synced_at IS NULL AND unsendable_reason IS NULL \
                   AND organization_id IS ?1 \
                 ORDER BY created_at, request_id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![owner, limit], |row| {
                Ok(PendingUsageEvent {
                    request_id: row.get(0)?,
                    provider: row.get(1)?,
                    model_requested: row.get(2)?,
                    model_resolved: row.get(3)?,
                    input_tokens: row.get(4)?,
                    output_tokens: row.get(5)?,
                    cached_read_tokens: row.get(6)?,
                    audio_input_tokens: row.get(7)?,
                    audio_output_tokens: row.get(8)?,
                    total_tokens: row.get(9)?,
                    audio_input_ms: row.get(10)?,
                    audio_output_ms: row.get(11)?,
                    total_cost_usd: row.get(12)?,
                    created_at: row.get(13)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(Some((owner, rows)))
    }

    /// Retire an event the server can never accept, such as usage for an
    /// organization the person has since left.
    ///
    /// The reason is a short safe code, never a provider or server message.
    #[allow(dead_code)]
    pub fn mark_usage_unsendable(
        &self,
        request_ids: &[String],
        reason: &str,
        now: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        {
            let mut statement = transaction
                .prepare(
                    "UPDATE usage_events SET unsendable_reason=?2, updated_at=?3 \
                     WHERE request_id=?1 AND synced_at IS NULL",
                )
                .map_err(db_error)?;
            for request_id in request_ids {
                statement
                    .execute(params![request_id, reason, now])
                    .map_err(db_error)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Mark a usage row reconciled once the server has accepted it.
    #[allow(dead_code)]
    pub fn mark_usage_synced(&self, request_id: &str, now: i64) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE usage_events SET synced_at=?2, updated_at=?2 WHERE request_id=?1",
                params![request_id, now],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Resolve a repository as a read-only local-observation target.
    ///
    /// A soft-deleted repository must stay absent from the workspace and must
    /// never be restored by a reporting request. Its locally recorded path is
    /// nevertheless still useful for safely matching coding-agent history by
    /// Git identity while the checkout exists. This narrow lookup is therefore
    /// intentionally separate from [`Self::repository`].
    pub(crate) fn observation_repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Return every named project a local observation may be attributed to.
    ///
    /// Tombstoned projects are excluded on purpose: a person who deleted a
    /// project must not see its name resurface in an All Projects report. Their
    /// activity is still shown, but through the opaque local-workspace
    /// projection instead of a named row.
    pub(crate) fn observation_repositories(
        &self,
        user_id: &str,
    ) -> Result<Vec<Repository>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(repositories)
    }

    pub(crate) fn managed_worktree_paths(&self) -> Result<Vec<ManagedWorktreePath>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT t.user_id,t.id,t.worktree_path,\
                        r.id,r.name,r.path,r.base_branch,r.origin,r.remote_url,r.color,r.avatar_url,r.created_at,r.updated_at, \
                        t.deleted_at,t.state \
                 FROM threads t \
                 JOIN repositories r ON r.id=t.repository_id AND r.user_id=t.user_id \
                 WHERE t.kind='repository' AND t.worktree_path<>'' \
                 ORDER BY t.worktree_path",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(ManagedWorktreePath {
                    user_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    repository: Repository {
                        id: row.get(3)?,
                        name: row.get(4)?,
                        path: row.get(5)?,
                        base_branch: row.get(6)?,
                        origin: row.get(7)?,
                        remote_url: row.get(8)?,
                        color: row.get(9)?,
                        avatar_url: row.get(10)?,
                        created_at: row.get(11)?,
                        updated_at: row.get(12)?,
                    },
                    retired: row.get::<_, Option<i64>>(13)?.is_some()
                        || row.get::<_, String>(14)? == "archived",
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    pub(crate) fn repoint_managed_worktree(
        &self,
        user_id: &str,
        thread_id: &str,
        previous_path: &str,
        next_path: &str,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET worktree_path=?1,updated_at=?2 \
                 WHERE id=?3 AND user_id=?4 AND worktree_path=?5 AND kind='repository' AND deleted_at IS NULL",
                params![next_path, chrono::Utc::now().timestamp(), thread_id, user_id, previous_path],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("managed worktree changed during relocation".into());
        }
        transaction
            .execute(
                "UPDATE plan_worktree_bindings SET worktree_path=?1 WHERE user_id=?2 AND thread_id=?3 AND worktree_path=?4",
                params![next_path, user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE plan_implementation_worktrees SET worktree_path=?1,updated_at=?2 \
                 WHERE user_id=?3 AND thread_id=?4 AND worktree_path=?5",
                params![
                    next_path,
                    chrono::Utc::now().timestamp(),
                    user_id,
                    thread_id,
                    previous_path
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    pub(crate) fn retire_managed_worktree_path(
        &self,
        user_id: &str,
        thread_id: &str,
        previous_path: &str,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET worktree_path='',updated_at=?1 \
                 WHERE id=?2 AND user_id=?3 AND worktree_path=?4 AND kind='repository' \
                   AND (deleted_at IS NOT NULL OR state='archived')",
                params![
                    chrono::Utc::now().timestamp(),
                    thread_id,
                    user_id,
                    previous_path
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("retired worktree changed during cleanup".into());
        }
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings WHERE user_id=?1 AND thread_id=?2 AND worktree_path=?3",
                params![user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_implementation_worktrees WHERE user_id=?1 AND thread_id=?2 AND worktree_path=?3",
                params![user_id, thread_id, previous_path],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    pub fn plan_draft(&self, user_id: &str, plan_id: &str) -> Result<Option<PlanDraft>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT plan_id,body,digest,updated_at FROM plan_drafts \
                 WHERE user_id=?1 AND plan_id=?2 AND kind='plan'",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanDraft {
                        plan_id: row.get(0)?,
                        body: row.get(1)?,
                        digest: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn save_plan_draft(
        &self,
        user_id: &str,
        plan_id: &str,
        body: &str,
        digest: &str,
        expected_digest: Option<&str>,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let now = chrono::Utc::now().timestamp();
        let changed = match expected_digest {
            Some(expected) => transaction
                .execute(
                    "UPDATE plan_drafts SET body=?1,digest=?2,updated_at=?3 \
                     WHERE user_id=?4 AND plan_id=?5 AND kind='plan' AND digest=?6",
                    params![body, digest, now, user_id, plan_id, expected],
                )
                .map_err(db_error)?,
            None => transaction
                .execute(
                    "INSERT OR IGNORE INTO plan_drafts(user_id,plan_id,kind,body,digest,updated_at) \
                     VALUES(?1,?2,'plan',?3,?4,?5)",
                    params![user_id, plan_id, body, digest, now],
                )
                .map_err(db_error)?,
        };
        if changed != 1 {
            return Err("plan draft conflict".to_string());
        }
        transaction.commit().map_err(db_error)
    }

    pub fn save_local_plan_revision(
        &self,
        user_id: &str,
        plan_id: &str,
        revision: &LocalPlanRevision,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO local_plan_revisions(\
                 user_id,plan_id,revision_id,aggregate_digest,tree_hash,documents_json,sub_plans_json,created_at\
                 ,base_branch,base_commit,planned_against_commit,working_tree_dirty\
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)\
                 ON CONFLICT(user_id,revision_id) DO NOTHING",
                params![
                    user_id,
                    plan_id,
                    revision.revision_id,
                    revision.aggregate_digest,
                    revision.tree_hash,
                    revision.documents_json,
                    revision.sub_plans_json,
                    chrono::Utc::now().timestamp(),
                    revision.base_branch,
                    revision.base_commit,
                    revision.planned_against_commit,
                    i64::from(revision.working_tree_dirty),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub(crate) fn legacy_plan_scopes(&self) -> Result<Vec<LegacyPlanScope>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_plan_scopes_v18')",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !exists {
            return Ok(Vec::new());
        }
        let mut statement = connection
            .prepare(
                "SELECT scope.user_id,scope.plan_id,scope.worktree_path,repository.path \
                 FROM legacy_plan_scopes_v18 AS scope \
                 LEFT JOIN repositories AS repository ON repository.id=scope.repository_id \
                   AND repository.user_id=scope.user_id \
                 ORDER BY scope.worktree_path",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(LegacyPlanScope {
                    user_id: row.get(0)?,
                    plan_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    repository_path: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        if rows.iter().any(|row| row.repository_path.is_empty()) {
            return Err("legacy plan scope has no registered repository".into());
        }
        Ok(rows)
    }

    pub(crate) fn reconciliation_repository_paths(&self) -> Result<Vec<String>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT path FROM repositories WHERE deleted_at IS NULL ORDER BY path",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }

    pub(crate) fn finish_legacy_plan_scope_cleanup(&self) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "store unavailable".to_string())?
            .execute_batch("DROP TABLE IF EXISTS legacy_plan_scopes_v18")
            .map_err(db_error)
    }

    pub(crate) fn artifact_relocation_rows(
        &self,
        old_root: &Path,
    ) -> Result<Vec<RelocatableArtifact>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let prefix = format!("{}%", old_root.to_string_lossy());
        let mut statement = connection
            .prepare(
                "SELECT artifact.id,artifact.conversation_id,artifact.sha256,artifact.storage_path, \
                        artifact.media_type,(SELECT block.label FROM conversation_item_content_blocks AS block \
                          WHERE block.artifact_id=artifact.id LIMIT 1),artifact.created_at \
                 FROM artifact_objects AS artifact \
                 WHERE artifact.storage_path LIKE ?1 ORDER BY artifact.id LIMIT 256",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([prefix], |row| {
                Ok(RelocatableArtifact {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    sha256: row.get(2)?,
                    storage_path: row.get(3)?,
                    media_type: row.get(4)?,
                    label: row.get(5)?,
                    created_at: row.get(6)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    pub(crate) fn repoint_artifact(
        &self,
        artifact_id: &str,
        old_path: &str,
        new_path: &Path,
    ) -> Result<(), String> {
        let changed = self
            .connection
            .lock()
            .map_err(|_| "store unavailable".to_string())?
            .execute(
                "UPDATE artifact_objects SET storage_path=?1 WHERE id=?2 AND storage_path=?3",
                params![new_path.to_string_lossy(), artifact_id, old_path],
            )
            .map_err(db_error)?;
        if changed == 1 {
            Ok(())
        } else {
            Err("artifact changed during relocation".into())
        }
    }

    pub fn latest_local_plan_revision(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<LocalPlanRevision>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT revision_id,aggregate_digest,tree_hash,documents_json,sub_plans_json,\
                        base_branch,base_commit,planned_against_commit,working_tree_dirty \
                 FROM local_plan_revisions WHERE user_id=?1 AND plan_id=?2 \
                 ORDER BY created_at DESC LIMIT 1",
                params![user_id, plan_id],
                |row| {
                    Ok(LocalPlanRevision {
                        revision_id: row.get(0)?,
                        aggregate_digest: row.get(1)?,
                        tree_hash: row.get(2)?,
                        documents_json: row.get(3)?,
                        sub_plans_json: row.get(4)?,
                        base_branch: row.get(5)?,
                        base_commit: row.get(6)?,
                        planned_against_commit: row.get(7)?,
                        working_tree_dirty: row.get::<_, i64>(8)? == 1,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn repository_by_path(
        &self,
        user_id: &str,
        path: &str,
    ) -> Result<Option<Repository>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE path=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![path, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn thread(&self, user_id: &str, thread_id: &str) -> Result<Option<Thread>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Every active repository worktree in one repository family.
    ///
    /// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
    ///
    /// Agent sessions groups a repository and its linked worktrees, so it needs
    /// the whole family to decide which worktree a discovered session ran in
    /// and therefore which one a resume would modify.
    pub fn repository_threads(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Vec<Thread>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads \
                 WHERE user_id=?1 AND repository_id=?2 AND kind='repository' \
                   AND deleted_at IS NULL AND state='active' \
                 ORDER BY last_active DESC \
                 LIMIT 512",
            )
            .map_err(db_error)?;
        let threads = statement
            .query_map(params![user_id, repository_id], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(threads)
    }

    /// Resolve one active repository worktree owned by this user.
    ///
    /// All Projects resume is permitted only when the catalog already bound a
    /// row to this exact thread. The lookup intentionally does not accept a
    /// repository id or a path from the renderer as a substitute.
    pub(crate) fn active_repository_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<Thread>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state,thread.archive_commit,thread.archived_at,thread.kind \
                 FROM threads AS thread JOIN repositories AS repository ON repository.id=thread.repository_id \
                 WHERE thread.id=?1 AND thread.user_id=?2 AND thread.kind='repository' \
                   AND thread.deleted_at IS NULL AND thread.state='active' \
                   AND repository.user_id=?2 AND repository.deleted_at IS NULL LIMIT 1",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn mark_thread_archiving(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self.lock_connection()?
            .execute(
                "UPDATE threads SET state='archiving',updated_at=?1 WHERE id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL AND state='active'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown active thread".into());
        }
        Ok(())
    }

    pub fn restore_thread_active(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self.lock_connection()?
            .execute(
                "UPDATE threads SET state='active',archive_commit=NULL,updated_at=?1 \
                 WHERE id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    /// Record the stable archive point before the worktree folder disappears.
    /// Startup recovery uses this checkpoint to distinguish a removable
    /// workspace from an archive that had not reached its durable boundary.
    pub fn checkpoint_thread_archive_commit(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: &str,
    ) -> Result<(), String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE threads SET archive_commit=?1,updated_at=?2 \
                 WHERE id=?3 AND user_id=?4 AND kind='repository' AND deleted_at IS NULL \
                   AND state='archiving'",
                params![
                    archive_commit,
                    chrono::Utc::now().timestamp(),
                    thread_id,
                    user_id
                ],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    /// Converge only interrupted archive operations. A recorded archive commit
    /// plus a missing worktree means Git removal already succeeded; otherwise
    /// the worktree remains usable and admission must be reopened.
    pub fn recover_interrupted_archives(&self) -> Result<(), String> {
        let rows = {
            let connection = self.lock_connection()?;
            let mut statement = connection
                .prepare(
                    "SELECT id,user_id,worktree_path,archive_commit FROM threads \
                     WHERE kind='repository' AND state='archiving' AND deleted_at IS NULL",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            rows
        };

        for (thread_id, user_id, worktree_path, archive_commit) in rows {
            if let Some(archive_commit) = archive_commit.filter(|commit| !commit.is_empty()) {
                if !std::path::Path::new(&worktree_path).exists() {
                    self.finish_thread_archive(
                        &user_id,
                        &thread_id,
                        &archive_commit,
                        chrono::Utc::now().timestamp(),
                    )?;
                    continue;
                }
            }
            self.restore_thread_active(&user_id, &thread_id)?;
        }
        Ok(())
    }

    pub fn finish_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: &str,
        archived_at: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE threads SET state='archived',archive_commit=?1,archived_at=?2,updated_at=?2 WHERE id=?3 AND user_id=?4 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![archive_commit, archived_at, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings WHERE user_id=?1 AND thread_id=?2",
                params![user_id, thread_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_implementation_worktrees WHERE user_id=?1 AND thread_id=?2",
                params![user_id, thread_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    pub fn registered_roots(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT path FROM repositories WHERE user_id=?1 AND deleted_at IS NULL \
                 UNION \
                 SELECT worktree_path FROM threads WHERE user_id=?1 AND kind='repository' AND deleted_at IS NULL AND state='active'",
            )
            .map_err(db_error)?;
        let roots = statement
            .query_map([user_id], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(roots)
    }

    pub fn plan_worktree_binding(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<PlanWorktreeBinding>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT plan_id,thread_id,worktree_path,created_at FROM plan_worktree_bindings \
                 WHERE user_id=?1 AND plan_id=?2",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanWorktreeBinding {
                        plan_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        worktree_path: row.get(2)?,
                        created_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn bind_plan_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
        thread_id: &str,
        worktree_path: &str,
    ) -> Result<PlanWorktreeBinding, String> {
        // Resolve the thread's stored worktree path under a short-lived lock,
        // then release it before validating the caller's path. Canonicalization
        // performs blocking filesystem IO (stat + readlink), which must never
        // run while the global connection mutex is held.
        let stored_worktree: Option<String> = {
            let connection = self.lock_connection()?;
            connection
                .query_row(
                    "SELECT worktree_path FROM threads \
                     WHERE id=?1 AND user_id=?2 AND kind='repository' \
                       AND deleted_at IS NULL AND state='active'",
                    params![thread_id, user_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?
        };
        let Some(stored_worktree) = stored_worktree else {
            return Err("unknown active repository thread".into());
        };
        // Match the caller's path against the thread's stored path off the lock.
        // A worktree may be referenced through a symlinked prefix (for example
        // the macOS `/tmp -> /private/tmp` alias), so both sides are compared
        // canonically when a verbatim comparison fails.
        if !worktree_paths_match(&stored_worktree, worktree_path) {
            return Err("unknown active repository thread".into());
        }

        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        // Re-read the snapshot inside the write transaction. If the thread was
        // relocated, archived, or deleted between the unlocked validation and
        // now, refuse rather than persist a stale binding. This is a pure string
        // comparison with no filesystem IO, so it is safe under the lock.
        let current_worktree: Option<String> = transaction
            .query_row(
                "SELECT worktree_path FROM threads \
                 WHERE id=?1 AND user_id=?2 AND kind='repository' \
                   AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if current_worktree.as_deref() != Some(stored_worktree.as_str()) {
            return Err("managed worktree changed during plan binding".into());
        }

        // A worktree hosts exactly one plan. The unique constraints on
        // (user_id, thread_id) and (user_id, worktree_path) make the
        // relationship one-to-one, so creating a plan in a worktree that already
        // has one deliberately evicts the prior binding. We clear any row that
        // collides on this plan, thread, or path before inserting the
        // replacement. The binding table is the single source of truth for which
        // plan owns a worktree; a caller holding an editor for an evicted plan
        // must reconcile against list_plan_worktree_bindings.
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings \
                 WHERE user_id=?1 AND (plan_id=?2 OR thread_id=?3 OR worktree_path=?4)",
                params![user_id, plan_id, thread_id, worktree_path],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO plan_worktree_bindings(user_id,plan_id,thread_id,worktree_path,created_at) \
                 VALUES(?1,?2,?3,?4,?5)",
                params![user_id, plan_id, thread_id, worktree_path, now],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(PlanWorktreeBinding {
            plan_id: plan_id.to_string(),
            thread_id: thread_id.to_string(),
            worktree_path: worktree_path.to_string(),
            created_at: now,
        })
    }

    pub fn list_plan_worktree_bindings(
        &self,
        user_id: &str,
    ) -> Result<Vec<PlanWorktreeBinding>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT plan_id,thread_id,worktree_path,created_at FROM plan_worktree_bindings \
                 WHERE user_id=?1 ORDER BY created_at DESC",
            )
            .map_err(db_error)?;
        let bindings = statement
            .query_map([user_id], |row| {
                Ok(PlanWorktreeBinding {
                    plan_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(bindings)
    }

    /// Return the still-active implementation workspace previously claimed by
    /// this plan. The join makes an archived or deleted thread unusable even if
    /// an interrupted legacy cleanup left a stale row behind.
    pub fn plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<PlanImplementationWorktree>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT implementation.plan_id,implementation.thread_id,implementation.worktree_path,\
                        implementation.confirmed_plan_revision_id,implementation.created_at,implementation.updated_at \
                 FROM plan_implementation_worktrees AS implementation \
                 JOIN threads AS thread ON thread.id=implementation.thread_id AND thread.user_id=implementation.user_id \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2 \
                   AND thread.kind='repository' AND thread.deleted_at IS NULL AND thread.state='active'",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanImplementationWorktree {
                        plan_id: row.get(0)?,
                        thread_id: row.get(1)?,
                        worktree_path: row.get(2)?,
                        confirmed_plan_revision_id: row.get(3)?,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Claim a newly created repository thread as a plan's one visible
    /// implementation workspace.
    ///
    /// The reader and writer share the exact same usability rule: a claim is
    /// reusable only when its repository thread is active and owned by this
    /// user. An archived, deleted, or archiving thread is not reusable, so the
    /// new active worktree replaces that stale claim atomically.
    pub fn claim_plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
        thread_id: &str,
        confirmed_plan_revision_id: &str,
    ) -> Result<PlanImplementationWorktree, PlanImplementationWorktreeClaimError> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let transaction = connection
            .transaction()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let thread_worktree: Option<String> = transaction
            .query_row(
                "SELECT worktree_path FROM threads WHERE id=?1 AND user_id=?2 \
                 AND kind='repository' AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        let Some(worktree_path) = thread_worktree else {
            return Err(PlanImplementationWorktreeClaimError::ThreadUnavailable);
        };
        let existing = transaction
            .query_row(
                "SELECT implementation.thread_id,implementation.created_at, \
                        EXISTS( \
                          SELECT 1 FROM threads AS thread \
                          WHERE thread.id=implementation.thread_id \
                            AND thread.user_id=implementation.user_id \
                            AND thread.kind='repository' \
                            AND thread.deleted_at IS NULL \
                            AND thread.state='active' \
                        ) \
                 FROM plan_implementation_worktrees AS implementation \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2",
                params![user_id, plan_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        if let Some((existing_thread_id, created_at, existing_is_active)) = existing {
            if existing_is_active && existing_thread_id != thread_id {
                return Err(PlanImplementationWorktreeClaimError::Conflict);
            }
            if existing_is_active {
                transaction
                    .execute(
                        "UPDATE plan_implementation_worktrees \
                         SET worktree_path=?1,confirmed_plan_revision_id=?2,updated_at=?3 \
                         WHERE user_id=?4 AND plan_id=?5",
                        params![
                            worktree_path,
                            confirmed_plan_revision_id,
                            now,
                            user_id,
                            plan_id
                        ],
                    )
                    .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            } else {
                transaction
                    .execute(
                        "UPDATE plan_implementation_worktrees \
                         SET thread_id=?1,worktree_path=?2,confirmed_plan_revision_id=?3, \
                             created_at=?4,updated_at=?4 \
                         WHERE user_id=?5 AND plan_id=?6",
                        params![
                            thread_id,
                            worktree_path,
                            confirmed_plan_revision_id,
                            now,
                            user_id,
                            plan_id,
                        ],
                    )
                    .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            }
            transaction
                .commit()
                .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
            return Ok(PlanImplementationWorktree {
                plan_id: plan_id.to_string(),
                thread_id: thread_id.to_string(),
                worktree_path: worktree_path.to_string(),
                confirmed_plan_revision_id: confirmed_plan_revision_id.to_string(),
                created_at: if existing_is_active { created_at } else { now },
                updated_at: now,
            });
        }
        transaction
            .execute(
                "INSERT INTO plan_implementation_worktrees(\
                   user_id,plan_id,thread_id,worktree_path,confirmed_plan_revision_id,created_at,updated_at\
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![user_id, plan_id, thread_id, worktree_path, confirmed_plan_revision_id, now, now],
            )
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        transaction
            .commit()
            .map_err(|_| PlanImplementationWorktreeClaimError::Internal)?;
        Ok(PlanImplementationWorktree {
            plan_id: plan_id.to_string(),
            thread_id: thread_id.to_string(),
            worktree_path: worktree_path.to_string(),
            confirmed_plan_revision_id: confirmed_plan_revision_id.to_string(),
            created_at: now,
            updated_at: now,
        })
    }

    /// Drop a claim only when its thread cannot satisfy the same active-thread
    /// predicate used by lookup and claim. This gives interrupted archives a
    /// bounded recovery path without letting a renderer detach a live workspace.
    pub fn release_unusable_plan_implementation_worktree(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "DELETE FROM plan_implementation_worktrees AS implementation \
                 WHERE implementation.user_id=?1 AND implementation.plan_id=?2 \
                   AND NOT EXISTS( \
                     SELECT 1 FROM threads AS thread \
                     WHERE thread.id=implementation.thread_id \
                       AND thread.user_id=implementation.user_id \
                       AND thread.kind='repository' \
                       AND thread.deleted_at IS NULL \
                       AND thread.state='active' \
                   )",
                params![user_id, plan_id],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Return the persisted default branch for one active repository worktree.
    /// The worktree path is scoped to the current user so renderer input cannot
    /// use another account's repository metadata.
    pub fn repository_base_branch_for_worktree(
        &self,
        user_id: &str,
        worktree_path: &str,
    ) -> Result<Option<String>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT r.base_branch FROM threads t \
                 JOIN repositories r ON r.id=t.repository_id AND r.user_id=t.user_id \
                 WHERE t.user_id=?1 AND t.worktree_path=?2 AND t.kind='repository' \
                   AND t.deleted_at IS NULL AND t.state='active' AND r.deleted_at IS NULL \
                 LIMIT 1",
                params![user_id, worktree_path],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn load_workspace(&self, user_id: &str) -> Result<WorkspaceStore, String> {
        let connection = self.lock_connection()?;
        let mut repositories_statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = repositories_statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut threads_statement = connection
            .prepare(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE user_id=?1 AND kind='repository' AND deleted_at IS NULL AND state='active' ORDER BY last_active DESC",
            )
            .map_err(db_error)?;
        let threads = threads_statement
            .query_map([user_id], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        Ok(WorkspaceStore {
            version: 2,
            repositories,
            threads,
        })
    }

    /// Soft-delete a repository and every workspace/conversation it owns in one
    /// transaction so a deleted repository cannot reappear through stale threads.
    pub fn soft_delete_repository(&self, user_id: &str, repository_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE repositories SET deleted_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown repositories".into());
        }
        // Remove search documents while their external-content source rows are
        // still visible.  The timeline itself remains recoverable until an
        // explicit retention pass physically purges this tombstoned data.
        transaction
            .execute(
                "DELETE FROM conversation_search_fts WHERE rowid IN ( \
                   SELECT item.rowid FROM conversation_items AS item \
                   JOIN conversations AS conversation ON conversation.id=item.conversation_id \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE item.user_id=?1 AND thread.kind='repository' AND thread.repository_id=?2 \
                 )",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversation_items SET deleted_at=?1 \
                 WHERE user_id=?2 AND deleted_at IS NULL AND conversation_id IN ( \
                   SELECT conversation.id FROM conversations AS conversation \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE conversation.user_id=?2 AND thread.kind='repository' AND thread.repository_id=?3 \
                 )",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE threads SET deleted_at=?1,updated_at=?1 WHERE repository_id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_worktree_bindings WHERE user_id=?1 AND thread_id IN ( \
                 SELECT id FROM threads WHERE repository_id=?2 AND user_id=?1 AND kind='repository')",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM plan_implementation_worktrees WHERE user_id=?1 AND thread_id IN ( \
                 SELECT id FROM threads WHERE repository_id=?2 AND user_id=?1 AND kind='repository')",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversations SET deleted_at=?1,updated_at=?1 WHERE user_id=?2 AND deleted_at IS NULL AND thread_id IN (SELECT id FROM threads WHERE repository_id=?3 AND user_id=?2 AND kind='repository')",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }
}

fn repository_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Repository> {
    Ok(Repository {
        id: row.get(0)?,
        name: row.get(1)?,
        path: row.get(2)?,
        base_branch: row.get(3)?,
        origin: row.get(4)?,
        remote_url: row.get(5)?,
        color: row.get(6)?,
        avatar_url: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn thread_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Thread> {
    Ok(Thread {
        id: row.get(0)?,
        repository_id: row.get(1)?,
        kind: thread_kind_from_sql(row.get::<_, String>(12)?)?,
        title: row.get(2)?,
        branch: row.get(3)?,
        worktree_path: row.get(4)?,
        last_active: row.get(5)?,
        pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        state: row.get(9)?,
        archive_commit: row.get(10)?,
        archived_at: row.get(11)?,
    })
}

fn thread_kind_from_sql(value: String) -> rusqlite::Result<ThreadKind> {
    match value.as_str() {
        "repository" => Ok(ThreadKind::Repository),
        "task" => Ok(ThreadKind::Task),
        _ => Err(rusqlite::Error::FromSqlConversionFailure(
            12,
            rusqlite::types::Type::Text,
            format!("unknown thread kind: {value}").into(),
        )),
    }
}

/// Translate a foreign-key violation into a message that names the actual cause.
///
/// RCA 2026-07-31: the desktop log filled with bare
/// `workspace database error: FOREIGN KEY constraint failed` lines, which say
/// which *rule* broke but not which parent row was missing. That cost real time
/// to diagnose. SQLite does not name the constraint, so the caller supplies the
/// parent it knows it depends on.
fn parented_db_error(error: rusqlite::Error, parent: &str, parent_id: &str) -> String {
    if is_foreign_key_violation(&error) {
        return format!("unknown {parent} '{parent_id}'");
    }
    db_error(error)
}

fn is_foreign_key_violation(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::ConstraintViolation
                && failure.extended_code == 787 // SQLITE_CONSTRAINT_FOREIGNKEY
    )
}

fn db_error(error: rusqlite::Error) -> String {
    format!("workspace database error: {error}")
}

/// Report whether two worktree paths refer to the same checkout.
///
/// Paths are compared verbatim first, then canonically so a symlinked prefix
/// (such as the macOS `/tmp -> /private/tmp` alias) still matches regardless of
/// which side is stored non-canonically. Canonicalization performs blocking
/// filesystem IO and must be called off the connection lock; a missing checkout
/// simply yields no canonical match rather than an error.
fn worktree_paths_match(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    let canonical = |path: &str| {
        std::fs::canonicalize(path)
            .ok()
            .map(|resolved| resolved.to_string_lossy().into_owned())
    };
    match (canonical(left), canonical(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

async fn run_store_command<T, F>(work: F) -> Result<T, crate::reliability::ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(std::time::Duration::from_secs(10), task)
        .await
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "timed_out",
                "The local repository database did not respond in time.",
                true,
            )
        })?
        .map_err(|_| crate::reliability::ServiceError::internal())?
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "unavailable",
                "The local repository database is unavailable.",
                true,
            )
        })
}

#[tauri::command]
pub async fn load_workspace(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
) -> Result<WorkspaceStore, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to load repositories.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.load_workspace(&user_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_repository(
    app: tauri::AppHandle,
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    repository_id: String,
) -> Result<(), crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage repositories.",
            false,
        )
    })?;
    // Before the registration goes, while the repository can still be reached:
    // stop this repository's reviewers, erase their exported source, and unpin
    // the trees they captured. Afterwards nothing knows which refs were Exec's,
    // so a cleanup that could not finish blocks the unregister rather than
    // leaving refs behind in someone's repository.
    if !crate::review::release_repository_reviews(&app, &user_id, &repository_id).await {
        return Err(crate::reliability::ServiceError::new(
            "repository_release_incomplete",
            "This repository could not be removed. Try again.",
            true,
        ));
    }
    let store = store.inner().clone();
    run_store_command(move || store.soft_delete_repository(&user_id, &repository_id)).await
}

#[tauri::command]
pub async fn collection_repository_sharing_statuses(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
) -> Result<Vec<data_collection::RepositorySharingStatus>, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage data sharing.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.repository_sharing_statuses(&user_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn collection_enable_repository_sharing(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    repository_id: String,
) -> Result<data_collection::RepositorySharingStatus, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage data sharing.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || {
        store.enable_repository_sharing(&user_id, &repository_id, chrono::Utc::now().timestamp())
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn collection_disable_repository_sharing(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    repository_id: String,
) -> Result<bool, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage data sharing.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || {
        store.disable_repository_sharing(&user_id, &repository_id, chrono::Utc::now().timestamp())
    })
    .await
}

fn current_user_id(auth: &crate::auth::AuthService) -> Result<String, String> {
    auth.current_user_id()
        .ok_or_else(|| "signed_out".to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::auth::PublicUser;

    pub(crate) fn user() -> PublicUser {
        PublicUser {
            id: "user-1".into(),
            email: "dev@example.com".into(),
            email_verified: true,
            display_name: "Dev".into(),
            given_name: "D".into(),
            family_name: "Ev".into(),
            avatar_url: String::new(),
        }
    }

    /// A store with one user and one Harness Host conversation, so voice rows
    /// have parents to reference and foreign keys are exercised rather than
    /// bypassed.
    pub(crate) fn store_with_conversation() -> Store {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
                   VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) \
                   VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','/tmp/thread-1'); \
                 INSERT INTO conversations( \
                   id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at \
                 ) VALUES( \
                   'conversation-1','thread-1','user-1','Conversation','codex','generated','ready',1,1 \
                 );",
            )
            .unwrap();
        drop(connection);
        store
    }

    #[test]
    fn observation_lookup_keeps_a_tombstoned_project_hidden_from_workspace_state() {
        let store = store_with_conversation();
        store
            .soft_delete_repository("user-1", "repository-1")
            .expect("tombstone repository");

        assert!(store
            .repository("user-1", "repository-1")
            .expect("workspace lookup")
            .is_none());
        assert!(store
            .load_workspace("user-1")
            .expect("workspace")
            .repositories
            .is_empty());

        // The singular lookup still resolves a tombstone: its path is a safe
        // identity-matching target while the checkout exists.
        let observed = store
            .observation_repository("user-1", "repository-1")
            .expect("observation lookup")
            .expect("tombstoned repository remains a safe observation target");
        assert_eq!(observed.id, "repository-1");
        // The All Projects listing excludes it, so its name never resurfaces in
        // a report after the person deleted the project.
        assert!(store
            .observation_repositories("user-1")
            .expect("all observation targets")
            .is_empty());
    }

    #[test]
    fn all_agent_sessions_keep_active_exec_history_but_not_deleted_history() {
        let store = store_with_conversation();
        {
            let connection = store.connection.lock().expect("store connection");
            connection
                .execute(
                    "INSERT INTO conversation_items( \
                       id,conversation_id,user_id,sequence,source,kind,content_origin,created_at \
                     ) VALUES( \
                       'item-1','conversation-1','user-1',1,'user','user_message','human_provided',1 \
                     )",
                    [],
                )
                .expect("conversation item");
        }

        let (active, truncated) = store
            .all_agent_session_conversations("user-1", 10)
            .expect("all active conversations");
        assert!(!truncated);
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].conversation_id, "conversation-1");
        assert!(store
            .active_repository_thread("user-1", "thread-1")
            .expect("active thread")
            .is_some());

        store
            .soft_delete_repository("user-1", "repository-1")
            .expect("tombstone repository");

        assert!(store
            .all_agent_session_conversations("user-1", 10)
            .expect("deleted conversations stay hidden")
            .0
            .is_empty());
        assert!(store
            .active_repository_thread("user-1", "thread-1")
            .expect("deleted thread lookup")
            .is_none());
    }

    #[test]
    fn implementation_worktree_claim_replaces_an_archiving_workspace_and_releases_after_archive() {
        let store = store_with_conversation();
        assert_eq!(
            store
                .claim_plan_implementation_worktree("user-1", "plan-1", "missing-thread", "rev-1")
                .expect_err("an unknown thread is not an active-claim conflict"),
            PlanImplementationWorktreeClaimError::ThreadUnavailable,
        );
        let claimed = store
            .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-1")
            .unwrap();
        assert_eq!(claimed.plan_id, "plan-1");
        assert_eq!(claimed.confirmed_plan_revision_id, "rev-1");
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            Some(claimed.clone()),
            "a retry can discover the same workspace after a later admission failure",
        );

        // Older clients stored a canonical path from renderer input. A repeat
        // claim derives the raw authoritative thread path and repairs that
        // legacy value instead of comparing two platform-specific spellings.
        {
            let connection = store.connection.lock().unwrap();
            connection
                .execute(
                    "UPDATE plan_implementation_worktrees SET worktree_path='\\\\?\\C:\\Users\\agent\\thread-1' \
                     WHERE user_id='user-1' AND plan_id='plan-1'",
                    [],
                )
                .unwrap();
        }

        let refreshed = store
            .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-2")
            .unwrap();
        assert_eq!(refreshed.created_at, claimed.created_at);
        assert_eq!(refreshed.confirmed_plan_revision_id, "rev-2");
        assert_eq!(refreshed.worktree_path, "/tmp/thread-1");
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap()
                .expect("an active claim remains readable")
                .worktree_path,
            "/tmp/thread-1",
        );

        store.mark_thread_archiving("user-1", "thread-1").unwrap();
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            None,
            "the reader treats an archiving workspace as unusable",
        );
        {
            let connection = store.connection.lock().unwrap();
            connection
                .execute(
                    "INSERT INTO threads( \
                       id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,state,kind \
                     ) VALUES( \
                       'thread-2','repository-1','user-1','Retry workspace',2,2,2,'thread-2','/tmp/thread-2','active','repository' \
                     )",
                    [],
                )
                .unwrap();
        }
        let replacement = store
            .claim_plan_implementation_worktree("user-1", "plan-1", "thread-2", "rev-3")
            .unwrap();
        assert_eq!(replacement.thread_id, "thread-2");
        assert_eq!(replacement.worktree_path, "/tmp/thread-2");
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            Some(replacement.clone()),
            "the writer replaces exactly the claim the reader cannot reuse",
        );

        store
            .finish_thread_archive("user-1", "thread-1", "archive-1", 2)
            .unwrap();
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            Some(replacement),
            "archiving the old workspace cannot erase the replacement claim",
        );

        store.mark_thread_archiving("user-1", "thread-2").unwrap();
        store
            .finish_thread_archive("user-1", "thread-2", "archive-2", 3)
            .unwrap();
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            None
        );
    }

    #[test]
    fn implementation_worktree_recovery_never_releases_an_active_claim() {
        let store = store_with_conversation();
        store
            .claim_plan_implementation_worktree("user-1", "plan-1", "thread-1", "rev-1")
            .unwrap();
        assert!(!store
            .release_unusable_plan_implementation_worktree("user-1", "plan-1")
            .unwrap());

        store.mark_thread_archiving("user-1", "thread-1").unwrap();
        assert!(store
            .release_unusable_plan_implementation_worktree("user-1", "plan-1")
            .unwrap());
        assert_eq!(
            store
                .plan_implementation_worktree("user-1", "plan-1")
                .unwrap(),
            None
        );
    }

    #[test]
    fn harness_enablement_is_explicit_and_does_not_discard_executable_overrides() {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();

        assert!(store.enabled_harness_ids("user-1").unwrap().is_empty());
        store
            .set_harness_executable_path("user-1", "codex", Some("/opt/tools/codex"), 1)
            .unwrap();
        store
            .set_harness_enabled("user-1", "codex", true, 2)
            .unwrap();
        assert!(store
            .enabled_harness_ids("user-1")
            .unwrap()
            .contains("codex"));

        store
            .set_harness_enabled("user-1", "codex", false, 3)
            .unwrap();
        assert!(!store
            .enabled_harness_ids("user-1")
            .unwrap()
            .contains("codex"));
        assert_eq!(
            store
                .harness_executable_paths("user-1")
                .unwrap()
                .get("codex")
                .map(String::as_str),
            Some("/opt/tools/codex"),
            "disabling composer visibility must preserve the configured executable",
        );
    }

    #[test]
    fn interrupted_archive_with_removed_worktree_is_finalized_on_startup() {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        let worktree = std::env::temp_dir().join(format!("exec-archive-{}", uuid::Uuid::new_v4()));
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(&format!(
                "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
                   VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
                   VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','{}','repository');",
                worktree.display()
            ))
            .unwrap();
        drop(connection);

        store.mark_thread_archiving("user-1", "thread-1").unwrap();
        store
            .checkpoint_thread_archive_commit("user-1", "thread-1", "archive-commit")
            .unwrap();
        store.recover_interrupted_archives().unwrap();

        let state: (String, Option<String>) = store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT state,archive_commit FROM threads WHERE id='thread-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, ("archived".into(), Some("archive-commit".into())));
    }

    #[test]
    fn file_store_uses_full_wal_durability_without_reader_owned_checkpoints() {
        let root =
            std::env::temp_dir().join(format!("exec-store-durability-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let store = Store::open(&root.join("exec.db")).unwrap();
        let connection = store.connection.lock().unwrap();
        let journal_mode: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        let synchronous: i64 = connection
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .unwrap();
        let auto_checkpoint: i64 = connection
            .query_row("PRAGMA wal_autocheckpoint", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode, "wal");
        assert_eq!(synchronous, 2);
        assert_eq!(auto_checkpoint, 0);
        drop(connection);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn shutdown_checkpoint_truncates_the_write_ahead_log() {
        // With autocheckpoint disabled the -wal file only ever collapses on the
        // explicit shutdown checkpoint. Prove a populated log is truncated back
        // to zero bytes so a clean quit does not strand the log and its shared
        // memory for the next launch to recover.
        let root =
            std::env::temp_dir().join(format!("exec-store-checkpoint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("exec.db");
        let wal = root.join("exec.db-wal");

        let store = Store::open(&database).unwrap();
        store.upsert_user(&user()).unwrap();

        let wal_before = std::fs::metadata(&wal)
            .expect("a committed write must create the -wal file")
            .len();
        assert!(
            wal_before > 0,
            "a committed write with autocheckpoint disabled must leave frames in -wal",
        );

        store.checkpoint_wal_for_shutdown();

        let wal_after = std::fs::metadata(&wal)
            .expect("the -wal file remains after a TRUNCATE checkpoint")
            .len();
        assert_eq!(
            wal_after, 0,
            "the shutdown checkpoint must truncate -wal back to zero bytes",
        );

        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_usage_event_is_idempotent_on_request_id_so_the_outbox_drain_can_retry() {
        // Postgres is the billing system of record; this table is an outbox.
        // A drain that retries after a partial failure must not double-bill, and
        // the local mirror must reject the duplicate the same way the server's
        // UNIQUE(request_id) does.
        let store = store_with_conversation();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
                   total_cost_usd,created_at,updated_at) \
                   VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',\
                   '0.01337000',1,1);",
            )
            .unwrap();

        let duplicate = connection.execute_batch(
            "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
               total_cost_usd,created_at,updated_at) \
               VALUES('usage-2','request-1','user-1','realtime','direct','openai','ok',\
               '0.01337000',2,2);",
        );
        assert!(
            duplicate.is_err(),
            "a repeated request_id must not create a second charge"
        );

        // Idempotent drain: the same statement the reconciler uses must be a
        // no-op rather than an error.
        connection
            .execute_batch(
                "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
                   total_cost_usd,created_at,updated_at) \
                   VALUES('usage-2','request-1','user-1','realtime','direct','openai','ok',\
                   '0.01337000',2,2) ON CONFLICT(request_id) DO NOTHING;",
            )
            .unwrap();
        let rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM usage_events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
    }

    #[test]
    fn the_usage_outbox_records_drains_and_marks_synced_exactly_once() {
        // T5.E: the local outbox half. Record while offline, list what is
        // pending, mark synced after the server accepts, and never resurface it.
        let store = store_with_conversation();
        let record = |id: &str, request: &str, synced: Option<i64>| {
            store
                .record_usage_event(NewUsageEvent {
                    id,
                    request_id: request,
                    user_id: "user-1",
                    organization_id: None,
                    thread_id: None,
                    realtime_session_id: None,
                    capability: "realtime",
                    path: "direct",
                    provider: "openai",
                    model_requested: "gpt-realtime",
                    model_resolved: "gpt-realtime",
                    status: "ok",
                    cost_source: "",
                    cost_accuracy: "unknown",
                    cost_status: "unavailable",
                    input_tokens: 10,
                    output_tokens: 20,
                    cached_read_tokens: 0,
                    audio_input_tokens: 5,
                    audio_output_tokens: 8,
                    total_tokens: 30,
                    audio_input_ms: 1000,
                    audio_output_ms: 2000,
                    total_cost_usd: "0.01337000",
                    now: 1,
                    synced_at: synced,
                })
                .unwrap();
        };

        record("u1", "request-1", None);
        record("u2", "request-2", Some(50)); // already synced at record time
                                             // Re-record request-1 (e.g. a retry path): must not duplicate.
        record("u1-dup", "request-1", None);

        let (owner, pending) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
        assert_eq!(owner, None, "legacy rows carry no organization owner");
        assert_eq!(
            pending.len(),
            1,
            "only the unsynced, non-duplicate row is pending"
        );
        assert_eq!(pending[0].request_id, "request-1");

        store.mark_usage_synced("request-1", 99).unwrap();
        assert!(
            store.next_unsynced_usage_batch(100).unwrap().is_none(),
            "a reconciled row must not resurface"
        );
    }

    /// Record one outbox event owned by `organization`.
    fn record_owned_usage(
        store: &Store,
        request_id: &str,
        organization: Option<&str>,
        created_at: i64,
    ) {
        store
            .record_usage_event(NewUsageEvent {
                id: request_id,
                request_id,
                user_id: "user-1",
                organization_id: organization,
                thread_id: None,
                realtime_session_id: None,
                capability: "realtime",
                path: "direct",
                provider: "openai",
                model_requested: "gpt-realtime",
                model_resolved: "gpt-realtime",
                status: "ok",
                cost_source: "",
                cost_accuracy: "unknown",
                cost_status: "unavailable",
                input_tokens: 1,
                output_tokens: 1,
                cached_read_tokens: 0,
                audio_input_tokens: 0,
                audio_output_tokens: 0,
                total_tokens: 2,
                audio_input_ms: 0,
                audio_output_ms: 0,
                total_cost_usd: "0.00100000",
                now: created_at,
                synced_at: None,
            })
            .unwrap();
    }

    #[test]
    fn the_usage_drain_groups_by_the_organization_that_owned_the_work() {
        // Switching Workspaces must never re-attribute usage that already
        // happened, so a batch may only ever contain one organization's events.
        let store = store_with_conversation();
        record_owned_usage(&store, "request-acme-1", Some("org_acme"), 1);
        record_owned_usage(&store, "request-side-1", Some("org_side"), 2);
        record_owned_usage(&store, "request-acme-2", Some("org_acme"), 3);

        let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
        assert_eq!(owner.as_deref(), Some("org_acme"));
        let ids: Vec<&str> = batch.iter().map(|e| e.request_id.as_str()).collect();
        assert_eq!(ids, vec!["request-acme-1", "request-acme-2"]);

        for id in ids {
            store.mark_usage_synced(id, 10).unwrap();
        }
        let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
        assert_eq!(owner.as_deref(), Some("org_side"));
        assert_eq!(batch.len(), 1);
    }

    #[test]
    fn a_retired_usage_event_cannot_wedge_the_drain_behind_it() {
        // A person removed from a Workspace before their usage synchronized
        // leaves an event the server will never accept. It must be retired with
        // a safe reason so later events still drain.
        let store = store_with_conversation();
        record_owned_usage(&store, "request-rejected", Some("org_gone"), 1);
        record_owned_usage(&store, "request-current", Some("org_acme"), 2);

        store
            .mark_usage_unsendable(
                &["request-rejected".to_string()],
                "organization_forbidden",
                5,
            )
            .unwrap();

        let (owner, batch) = store.next_unsynced_usage_batch(100).unwrap().unwrap();
        assert_eq!(owner.as_deref(), Some("org_acme"));
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].request_id, "request-current");

        let connection = store.connection.lock().unwrap();
        let reason: String = connection
            .query_row(
                "SELECT unsendable_reason FROM usage_events WHERE request_id='request-rejected'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(reason, "organization_forbidden");
    }

    #[test]
    fn recorded_usage_ownership_is_never_rewritten_by_a_later_record() {
        // The outbox is the durable record of who owned the work. A retry that
        // arrives after a Workspace switch must not overwrite that ownership.
        let store = store_with_conversation();
        record_owned_usage(&store, "request-1", Some("org_acme"), 1);
        record_owned_usage(&store, "request-1", Some("org_side"), 2);

        let connection = store.connection.lock().unwrap();
        let owner: String = connection
            .query_row(
                "SELECT organization_id FROM usage_events WHERE request_id='request-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(owner, "org_acme");
    }

    #[test]
    fn money_is_stored_as_an_exact_decimal_string_not_a_float() {
        // Server side is numeric(18,8). A float round-trip would silently lose
        // cents across an hours-long realtime session.
        let store = store_with_conversation();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,\
                   total_cost_usd,created_at,updated_at) \
                   VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',\
                   '0.10000000000000000555',1,1);",
            )
            .unwrap();
        let cost: String = connection
            .query_row(
                "SELECT total_cost_usd FROM usage_events WHERE id='usage-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cost, "0.10000000000000000555");
    }

    #[test]
    fn unsynced_usage_events_are_cheap_to_find_for_the_drain() {
        let store = store_with_conversation();
        let connection = store.connection.lock().unwrap();
        connection
            .execute_batch(
                "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at,synced_at) \
                   VALUES('usage-1','request-1','user-1','realtime','direct','openai','ok',1,1,10); \
                 INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at) \
                   VALUES('usage-2','request-2','user-1','realtime','direct','openai','ok',2,2);",
            )
            .unwrap();
        let pending: Vec<String> = connection
            .prepare(
                "SELECT request_id FROM usage_events WHERE synced_at IS NULL ORDER BY created_at",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(pending, vec!["request-2".to_string()]);

        let plan: String = connection
            .query_row(
                "EXPLAIN QUERY PLAN SELECT request_id FROM usage_events WHERE synced_at IS NULL",
                [],
                |row| row.get(3),
            )
            .unwrap();
        assert!(
            plan.contains("usage_events_sync_idx"),
            "outbox drain must use the sync index, got: {plan}"
        );
    }

    #[test]
    fn historical_stt_and_tts_usage_rows_remain_storable_for_billing_history() {
        // Category E of the removal inventory: the capabilities are retired for
        // new writes at the application layer, but rows already billed must stay
        // queryable forever, so the constraint keeps accepting them.
        let store = store_with_conversation();
        let connection = store.connection.lock().unwrap();
        for (id, request, capability) in [
            ("usage-1", "request-1", "stt"),
            ("usage-2", "request-2", "tts"),
            ("usage-3", "request-3", "completion"),
            ("usage-4", "request-4", "realtime"),
        ] {
            connection
                .execute(
                    "INSERT INTO usage_events(id,request_id,user_id,capability,path,provider,status,created_at,updated_at) \
                       VALUES(?1,?2,'user-1',?3,'direct','openai','ok',1,1)",
                    params![id, request, capability],
                )
                .unwrap();
        }
        let stored: i64 = connection
            .query_row("SELECT COUNT(*) FROM usage_events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, 4);
    }

    /// RCA 2026-07-31 regression.
    ///
    /// Voice Input Host opened a realtime session against its synthetic boot session
    /// id, which is not a workspace conversation. The write correctly failed, but
    /// the message was a bare `FOREIGN KEY constraint failed` that named neither
    /// the table nor the missing row, and it repeated once per streamed event.
    /// The error must name the actual cause.
    #[test]
    fn a_realtime_session_for_an_unknown_conversation_names_the_missing_conversation() {
        let store = store_with_conversation();

        let error = store
            .insert_realtime_session(NewRealtimeSession {
                id: "realtime-1",
                // A bare UUID, exactly the shape the Voice Input Host boot session used.
                conversation_id: "55d7ba26-ffad-4992-9db8-654738466a75",
                user_id: "user-1",
                provider: "openai",
                model: "gpt-realtime",
                voice: "ash",
                predecessor_id: None,
                surface: "console",
                started_at: 1,
            })
            .expect_err("a realtime session must not attach to a missing conversation");

        assert_eq!(
            error, "unknown conversation '55d7ba26-ffad-4992-9db8-654738466a75'",
            "the log must name the missing row, not just the broken rule"
        );
        assert!(
            !error.contains("FOREIGN KEY"),
            "a raw constraint message is what made this cost hours to diagnose"
        );
    }

    /// A genuine workspace conversation still persists, so the diagnostic change
    /// did not turn a working write into a rejection.
    #[test]
    fn a_realtime_session_for_a_real_conversation_still_persists() {
        let store = store_with_conversation();

        store
            .insert_realtime_session(NewRealtimeSession {
                id: "realtime-1",
                conversation_id: "conversation-1",
                user_id: "user-1",
                provider: "openai",
                model: "gpt-realtime",
                voice: "ash",
                predecessor_id: None,
                surface: "console",
                started_at: 1,
            })
            .expect("a real conversation must accept a realtime session");

        let stored: i64 = store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM realtime_sessions WHERE conversation_id='conversation-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, 1);
    }

    #[test]
    fn a_realtime_session_records_its_rollover_lineage() {
        // Hours-long conversations roll over to a fresh provider session; without
        // lineage, usage attribution and transcript continuity break at the seam.
        let store = store_with_conversation();
        // Use the real writers (T11 dependency on the T5.A table): the rollover
        // manager opens rt-1, then rolls over to rt-2 linked back to rt-1.
        let base = NewRealtimeSession {
            id: "rt-1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            provider: "openai",
            model: "gpt-realtime",
            voice: "ash",
            predecessor_id: None,
            surface: "console",
            started_at: 1,
        };
        store.insert_realtime_session(base.clone()).unwrap();
        store.insert_realtime_session(base.clone()).unwrap(); // idempotent on id
        store
            .insert_realtime_session(NewRealtimeSession {
                id: "rt-2",
                predecessor_id: Some("rt-1"),
                started_at: 2,
                ..base
            })
            .unwrap();
        store
            .end_realtime_session("rt-1", "context_limit", 2)
            .unwrap();
        store
            .end_realtime_session("rt-1", "transport_lost", 9)
            .unwrap(); // no overwrite

        let connection = store.connection.lock().unwrap();
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM realtime_sessions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 2, "re-open of rt-1 must not duplicate");
        let (ended, reason): (Option<i64>, Option<String>) = connection
            .query_row(
                "SELECT ended_at, end_reason FROM realtime_sessions WHERE id='rt-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(ended, Some(2));
        assert_eq!(
            reason.as_deref(),
            Some("context_limit"),
            "first close reason wins"
        );
        let predecessor: Option<String> = connection
            .query_row(
                "SELECT predecessor_id FROM realtime_sessions WHERE id='rt-2'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(predecessor.as_deref(), Some("rt-1"));

        let foreign_key_errors: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(foreign_key_errors, 0);
    }

    #[test]
    fn model_selection_is_data_driven_by_purpose_and_tier() {
        // T6.D: adding or changing a model is a row, not a release. Built-in
        // defaults exist from the first boot, keyed by purpose and tier only.
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();

        let voice = store
            .default_model_profile("user-1", "voice")
            .unwrap()
            .expect("a built-in voice default must exist");
        assert_eq!(voice.provider, "openai");
        assert_eq!(voice.tier, "fast");
        assert!(
            voice.params_json.contains("ash"),
            "voice params carry the voice name"
        );

        let agent = store
            .default_model_profile("user-1", "agent")
            .unwrap()
            .expect("a built-in agent default must exist");
        assert_eq!(
            agent.tier, "balanced",
            "the agent default is the balanced tier"
        );

        // A model change is a row: changing the id requires no code change.
        let connection = store.connection.lock().unwrap();
        connection
            .execute(
                "UPDATE model_profiles SET model_id='claude-sonnet-5' \
                 WHERE id='builtin:agent:balanced'",
                [],
            )
            .unwrap();
        let changed: String = connection
            .query_row(
                "SELECT model_id FROM model_profiles WHERE id='builtin:agent:balanced'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(changed, "claude-sonnet-5");

        // The schema uses purpose and tier, never a third meaning of `role`.
        let columns: Vec<String> = connection
            .prepare("SELECT name FROM pragma_table_info('model_profiles')")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(columns.iter().any(|c| c == "purpose"));
        assert!(columns.iter().any(|c| c == "tier"));
        assert!(
            !columns.iter().any(|c| c == "role"),
            "the word role is not reused"
        );
    }

    #[test]
    fn scopes_workspace_rows_by_user() {
        let store = Store::open_in_memory().unwrap();
        let mut second = user();
        second.id = "user-2".into();
        second.email = "other@example.com".into();
        store.upsert_user(&user()).unwrap();
        store.upsert_user(&second).unwrap();
        assert!(store
            .load_workspace("user-2")
            .unwrap()
            .repositories
            .is_empty());
    }

    #[test]
    fn bind_plan_worktree_replaces_existing_thread_binding() {
        let store = store_with_conversation();
        // First binding succeeds.
        let first = store
            .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/thread-1")
            .expect("first binding succeeds");
        assert_eq!(first.plan_id, "plan-1");
        assert_eq!(first.thread_id, "thread-1");

        // A second plan for the same thread evicts the first binding on the
        // UNIQUE(user_id, thread_id) constraint instead of failing.
        let second = store
            .bind_plan_worktree("user-1", "plan-2", "thread-1", "/tmp/thread-1")
            .expect("second binding rebinds thread-1 to plan-2");
        assert_eq!(second.plan_id, "plan-2");
        assert_eq!(second.thread_id, "thread-1");

        let bindings = store
            .list_plan_worktree_bindings("user-1")
            .expect("list bindings");
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].plan_id, "plan-2");
        assert_eq!(bindings[0].thread_id, "thread-1");
    }

    #[test]
    fn bind_plan_worktree_evicts_prior_binding_that_collides_on_worktree_path() {
        let store = store_with_conversation();
        // A second active repository thread pointed at the same checkout path.
        // This exercises the UNIQUE(user_id, worktree_path) eviction arm, which
        // is distinct from the thread_id arm above.
        {
            let connection = store.connection.lock().expect("store connection");
            connection
                .execute(
                    "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
                     VALUES('thread-2','repository-1','user-1','Thread Two',1,1,1,'thread-2','/tmp/thread-1','repository')",
                    [],
                )
                .expect("second thread");
        }

        store
            .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/thread-1")
            .expect("first binding succeeds");
        let rebound = store
            .bind_plan_worktree("user-1", "plan-2", "thread-2", "/tmp/thread-1")
            .expect("second binding evicts the worktree-path collision");
        assert_eq!(rebound.plan_id, "plan-2");
        assert_eq!(rebound.thread_id, "thread-2");

        let bindings = store
            .list_plan_worktree_bindings("user-1")
            .expect("list bindings");
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].plan_id, "plan-2");
        assert_eq!(bindings[0].worktree_path, "/tmp/thread-1");
    }

    #[test]
    fn bind_plan_worktree_rejects_a_path_that_is_not_the_thread_checkout() {
        let store = store_with_conversation();
        let error = store
            .bind_plan_worktree("user-1", "plan-1", "thread-1", "/tmp/somewhere-else")
            .expect_err("a path that is not the thread checkout is rejected");
        assert_eq!(error, "unknown active repository thread");
        assert!(store
            .list_plan_worktree_bindings("user-1")
            .expect("list bindings")
            .is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn bind_plan_worktree_matches_a_symlinked_checkout_path() {
        use std::os::unix::fs::symlink;

        // A real checkout reached through a symlinked prefix: the thread stores
        // the resolved path while the caller passes the symlinked alias (the
        // macOS `/tmp -> /private/tmp` case). Binding must still succeed.
        let root = std::env::temp_dir().join(format!("exec-bind-{}", uuid::Uuid::new_v4()));
        let real = root.join("real");
        let link = root.join("link");
        std::fs::create_dir_all(&real).expect("create real checkout");
        symlink(&real, &link).expect("create symlink alias");
        let resolved = std::fs::canonicalize(&real)
            .expect("canonicalize real checkout")
            .to_string_lossy()
            .into_owned();

        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        {
            let connection = store.connection.lock().unwrap();
            connection
                .execute_batch(&format!(
                    "INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
                       VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main'); \
                     INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
                       VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','{}','repository');",
                    resolved
                ))
                .unwrap();
        }

        let binding = store
            .bind_plan_worktree("user-1", "plan-1", "thread-1", &link.to_string_lossy())
            .expect("symlinked alias resolves to the stored checkout");
        // The caller's path is persisted verbatim; matching is only for
        // validation, not rewriting.
        assert_eq!(binding.worktree_path, link.to_string_lossy());

        std::fs::remove_dir_all(&root).ok();
    }
}
