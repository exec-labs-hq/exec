//! OpenCode sessions, read from its live SQLite database.
//!
//! Layout observed on 2026-09-07:
//!
//! ```text
//! ~/.local/share/opencode/opencode.db
//! session(id ses_..., project_id, directory, title, time_created, time_updated)
//! message(id, session_id, time_created, data {"role","agent","model",...})
//! part(id, message_id, session_id, time_created, data {"type",...})
//! project(id, worktree, ...)
//! ```
//!
//! OpenCode keeps no transcript files, so it cannot use the file-walk adapter
//! path: there is nothing to walk. Instead the index queries this database
//! read-only on every refresh with bounded row counts and a busy timeout. A
//! resumed row opens the provider's own terminal UI with its `ses_...` id.
//!
//! ## Safety
//!
//! The database is opened read-only with a short busy timeout and never
//! written. The session id is grammar-checked before it reaches SQL, and
//! titles are sanitized before display like every other provider.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, Error, ErrorCode, OpenFlags, OptionalExtension};
use serde_json::Value;

use super::{AgentExperience, ResumeContract, SessionSourceAdapter};

/// Stable key. Matches `OPENCODE_HARNESS_ID`, which is what joins a discovered
/// OpenCode session with an Exec conversation that already owns it.
pub const OPENCODE_PROVIDER_ID: &str = "opencode";

/// Sessions read per refresh. The table is tiny (single digits on real
/// machines); the bound keeps a pathological database from deciding memory.
const MAX_SESSIONS_PER_REFRESH: usize = 2_000;
const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800; // 2000-01-01 UTC.
const MAX_TITLE_BYTES: usize = 4_096;
const MAX_DIRECTORY_BYTES: usize = 4_096;
const DATABASE_BUSY_TIMEOUT: Duration = Duration::from_millis(500);
const RESUME_QUERY_TIMEOUT: Duration = Duration::from_secs(2);

pub struct OpenCodeSource;

impl SessionSourceAdapter for OpenCodeSource {
    fn provider_id(&self) -> &'static str {
        OPENCODE_PROVIDER_ID
    }

    fn display_name(&self) -> &'static str {
        "OpenCode"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".local/share/opencode")]
    }

    fn is_candidate(&self, _file_name: &str) -> bool {
        // The database is read through SQL, never through the line reader.
        false
    }

    fn absorb(&self, _record: &Value, _header: &mut super::SessionHeader) {}

    fn first_prompt(&self, _record: &Value) -> Option<String> {
        None
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}

/// Location of the live OpenCode database under one home directory.
pub fn db_path(home: &Path) -> PathBuf {
    home.join(".local/share/opencode/opencode.db")
}

/// One OpenCode session, as the index needs it.
#[derive(Debug, Clone)]
pub struct OpenCodeSessionFact {
    pub session_id: String,
    pub title: Option<String>,
    pub directory: PathBuf,
    /// Seconds since the Unix epoch.
    pub updated_at: i64,
}

/// Grammar for a session id that may reach SQL and argv.
pub fn validated_session_id(raw: &str) -> Option<&str> {
    let acceptable = !raw.is_empty()
        && raw.len() <= 128
        && !raw.starts_with('-')
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    acceptable.then_some(raw)
}

#[derive(Debug, Clone, Default)]
pub struct OpenCodeRead {
    pub facts: Vec<OpenCodeSessionFact>,
    pub examined: usize,
    pub omitted: usize,
    pub limited: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenCodeReadError {
    Missing,
    PermissionDenied,
    IncompatibleSchema,
    TimedOut,
    Unavailable,
}

fn open_read_only(path: &Path, deadline: Instant) -> Result<Connection, OpenCodeReadError> {
    if Instant::now() >= deadline {
        return Err(OpenCodeReadError::TimedOut);
    }
    match File::open(path) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(OpenCodeReadError::PermissionDenied);
        }
        Err(_) => return Err(OpenCodeReadError::Unavailable),
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| database_error(error, OpenCodeReadError::Unavailable))?;
    connection
        .busy_timeout(DATABASE_BUSY_TIMEOUT)
        .map_err(|error| database_error(error, OpenCodeReadError::Unavailable))?;
    // SQLite's lock timeout does not interrupt a CPU-heavy query plan. This
    // gives the catalog's source deadline the same meaning for database and
    // transcript readers.
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));
    Ok(connection)
}

fn database_error(error: Error, fallback: OpenCodeReadError) -> OpenCodeReadError {
    match error {
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted => {
            OpenCodeReadError::TimedOut
        }
        _ => fallback,
    }
}

fn ensure_database(path: &Path) -> Result<(), OpenCodeReadError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Ok(_) => Err(OpenCodeReadError::IncompatibleSchema),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(OpenCodeReadError::Missing)
        }
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(OpenCodeReadError::PermissionDenied)
        }
        Err(_) => Err(OpenCodeReadError::Unavailable),
    }
}

fn has_usable_timestamp(timestamp: i64) -> bool {
    let latest = chrono::Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

/// Every non-empty session in the database, newest first, bounded.
///
/// A `session` row alone is not evidence that anyone did work. OpenCode creates
/// these rows before a prompt is sent, and listing them made the product show
/// empty OpenCode sessions. A reviewed `message` row is the minimum durable
/// activity evidence we can require without reading message contents.
pub fn list_sessions(home: &Path, deadline: Instant) -> Result<OpenCodeRead, OpenCodeReadError> {
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, deadline)?;
    let mut statement = connection
        .prepare(
            "SELECT CASE WHEN length(id) BETWEEN 1 AND 128 THEN id END, \
                    CASE WHEN length(directory) BETWEEN 1 AND ?1 THEN directory END, \
                    CASE WHEN length(title) <= ?2 THEN title END, \
                    time_updated, \
                    EXISTS(SELECT 1 FROM message WHERE message.session_id=session.id) \
             FROM session \
             ORDER BY time_updated DESC LIMIT ?3",
        )
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    let rows = statement
        .query_map(
            params![
                MAX_DIRECTORY_BYTES as i64,
                MAX_TITLE_BYTES as i64,
                (MAX_SESSIONS_PER_REFRESH + 1) as i64
            ],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    let mut result = OpenCodeRead::default();
    for row in rows {
        if Instant::now() >= deadline {
            return Err(OpenCodeReadError::TimedOut);
        }
        if result.examined >= MAX_SESSIONS_PER_REFRESH {
            result.limited = true;
            break;
        }
        result.examined += 1;
        let (id, directory, title, updated_ms, has_activity) =
            row.map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
        let Some(session_id) = id.as_deref().and_then(validated_session_id) else {
            result.omitted += 1;
            continue;
        };
        let Some(directory) = directory.map(PathBuf::from) else {
            result.omitted += 1;
            continue;
        };
        if !directory.is_absolute() {
            result.omitted += 1;
            continue;
        }
        if has_activity == 0 {
            result.omitted += 1;
            continue;
        }
        let Some(updated_at) = updated_ms
            .map(|timestamp| timestamp.div_euclid(1_000))
            .filter(|timestamp| has_usable_timestamp(*timestamp))
        else {
            result.omitted += 1;
            continue;
        };
        result.facts.push(OpenCodeSessionFact {
            session_id: session_id.to_string(),
            title: title.and_then(|title| (!title.trim().is_empty()).then_some(title)),
            directory,
            updated_at,
        });
    }
    Ok(result)
}

/// Re-read the directory of one session immediately before a resume.
///
/// This is intentionally a narrow query instead of a full refresh. A database
/// row can disappear or point elsewhere between cataloging and a click. The
/// caller compares the returned directory with the native-only catalog fact
/// and refuses the action on any difference.
pub fn session_directory(
    home: &Path,
    session_id: &str,
) -> Result<Option<PathBuf>, OpenCodeReadError> {
    let Some(session_id) = validated_session_id(session_id) else {
        return Err(OpenCodeReadError::IncompatibleSchema);
    };
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, Instant::now() + RESUME_QUERY_TIMEOUT)?;
    let row = connection
        .query_row(
            "SELECT CASE WHEN length(directory) BETWEEN 1 AND ?2 THEN directory END, \
                    EXISTS(SELECT 1 FROM message WHERE message.session_id=session.id) \
             FROM session WHERE id=?1 LIMIT 1",
            params![session_id, MAX_DIRECTORY_BYTES as i64],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|error| database_error(error, OpenCodeReadError::IncompatibleSchema))?;
    Ok(row
        .and_then(|(directory, has_activity)| (has_activity != 0).then_some(directory).flatten())
        .and_then(|directory| {
            let directory = PathBuf::from(directory);
            directory.is_absolute().then_some(directory)
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_ids_with_shell_syntax_are_refused() {
        assert!(validated_session_id("ses_abc123").is_some());
        assert!(validated_session_id("--dangerous").is_none());
        assert!(validated_session_id("").is_none());
        assert!(validated_session_id("id with space").is_none());
    }

    #[test]
    fn missing_database_is_an_error_not_a_panic() {
        let home = std::env::temp_dir().join(format!(
            "exec-opencode-missing-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&home).expect("temp home");
        assert!(matches!(
            list_sessions(&home, Instant::now() + Duration::from_secs(1)),
            Err(OpenCodeReadError::Missing)
        ));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn valid_rows_are_admitted_while_future_timestamps_are_omitted() {
        let home = std::env::temp_dir().join(format!(
            "exec-opencode-reader-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let database = db_path(&home);
        std::fs::create_dir_all(database.parent().expect("database parent"))
            .expect("database directory");
        let workspace = home.join("workspace");
        std::fs::create_dir_all(&workspace).expect("workspace");
        let connection = Connection::open(&database).expect("database");
        connection
            .execute_batch(
                "CREATE TABLE session( \
                   id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER); \
                 CREATE TABLE message(session_id TEXT NOT NULL);",
            )
            .expect("schema");
        connection
            .execute(
                "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
                params![
                    "ses_valid",
                    workspace.to_string_lossy(),
                    chrono::Utc::now().timestamp_millis()
                ],
            )
            .expect("valid session");
        connection
            .execute(
                "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
                params![
                    "ses_invalid",
                    workspace.to_string_lossy(),
                    chrono::Utc::now()
                        .timestamp_millis()
                        .saturating_add(3_600_000)
                ],
            )
            .expect("future session");
        connection
            .execute(
                "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
                params![
                    "ses_empty",
                    workspace.to_string_lossy(),
                    chrono::Utc::now().timestamp_millis()
                ],
            )
            .expect("empty session");
        connection
            .execute(
                "INSERT INTO message(session_id) VALUES(?1),(?2)",
                params!["ses_valid", "ses_invalid"],
            )
            .expect("activity evidence");
        drop(connection);

        let read =
            list_sessions(&home, Instant::now() + Duration::from_secs(1)).expect("read sessions");

        assert_eq!(read.examined, 3);
        assert_eq!(read.facts.len(), 1);
        assert_eq!(read.facts[0].session_id, "ses_valid");
        assert_eq!(read.omitted, 2);
        let _ = std::fs::remove_dir_all(home);
    }
}
