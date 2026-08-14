use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) mod artifacts;
mod backup;
pub(crate) mod conversations;
pub(crate) mod data_collection;
pub(crate) mod integrity;
pub(crate) mod ledger;
pub(crate) mod lifecycle;
pub(crate) mod migrations;
pub(crate) mod work;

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

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThreadKind {
    Repository,
    Ambient,
    WorkProject,
    WorkInbox,
}

impl ThreadKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Repository => "repository",
            Self::Ambient => "ambient",
            Self::WorkProject => "work_project",
            Self::WorkInbox => "work_inbox",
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

    // Example: T4 registers `/Users/me/code/exec`, then persists that absolute
    // path here. The path is machine-local; sync copies only portable metadata.
    pub fn insert_repository(&self, user_id: &str, repository: &Repository) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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

    /// Seed the built-in default model profiles if none exist yet. Idempotent:
    /// safe to call on every boot. Built-ins are user_id NULL.
    pub fn seed_default_model_profiles(&self) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn repository_by_path(
        &self,
        user_id: &str,
        path: &str,
    ) -> Result<Option<Repository>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn mark_thread_archiving(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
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
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE threads SET state='active',updated_at=?1 WHERE id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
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
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE threads SET state='archived',archive_commit=?1,archived_at=?2,updated_at=?2 WHERE id=?3 AND user_id=?4 AND kind='repository' AND deleted_at IS NULL AND state='archiving'",
                params![archive_commit, archived_at, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    pub fn registered_roots(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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

    pub fn load_workspace(&self, user_id: &str) -> Result<WorkspaceStore, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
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
        "ambient" => Ok(ThreadKind::Ambient),
        "work_project" => Ok(ThreadKind::WorkProject),
        "work_inbox" => Ok(ThreadKind::WorkInbox),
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
}
