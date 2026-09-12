//! Guarded compatibility reader for Antigravity conversation summaries.
//!
//! The summary database is used only for session discovery. It is not a
//! billing API: opaque per-conversation blobs are deliberately excluded from
//! model and usage accounting until Google publishes a stable contract.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, Error, ErrorCode, OpenFlags, OptionalExtension};
use serde_json::Value;

use super::{AgentExperience, ResumeContract, SessionSourceAdapter};

/// Stable canonical integration key.
pub const ANTIGRAVITY_PROVIDER_ID: &str = "antigravity";

const MAX_SESSIONS_PER_REFRESH: usize = 2_000;
const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800; // 2000-01-01 UTC.
const MAX_TITLE_BYTES: usize = 4_096;
const MAX_WORKSPACE_URIS_BYTES: usize = 16 * 1024;
const DATABASE_BUSY_TIMEOUT: Duration = Duration::from_millis(500);
const RESUME_QUERY_TIMEOUT: Duration = Duration::from_secs(2);

pub struct AntigravitySource;

impl SessionSourceAdapter for AntigravitySource {
    fn provider_id(&self) -> &'static str {
        ANTIGRAVITY_PROVIDER_ID
    }

    fn display_name(&self) -> &'static str {
        "Antigravity"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".gemini/antigravity-cli")]
    }

    fn is_candidate(&self, _file_name: &str) -> bool {
        false
    }

    fn absorb(&self, _record: &Value, _header: &mut super::SessionHeader) {}

    fn first_prompt(&self, _record: &Value) -> Option<String> {
        None
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: ANTIGRAVITY_PROVIDER_ID,
        }
    }
}

/// Location of the live Antigravity summaries database under one home directory.
pub fn db_path(home: &Path) -> PathBuf {
    home.join(".gemini/antigravity-cli/conversation_summaries.db")
}

/// One source-backed Antigravity session fact.
#[derive(Debug, Clone)]
pub struct AntigravitySessionFact {
    pub session_id: String,
    pub title: Option<String>,
    pub directory: PathBuf,
    pub updated_at: i64,
}

/// Counts accompany facts so invalid source rows stay observable without
/// becoming a session row.
#[derive(Debug, Clone, Default)]
pub struct AntigravityRead {
    pub facts: Vec<AntigravitySessionFact>,
    pub examined: usize,
    pub omitted: usize,
    pub limited: bool,
}

/// Closed, non-sensitive read outcomes used by the coordinator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AntigravityReadError {
    Missing,
    PermissionDenied,
    IncompatibleSchema,
    TimedOut,
    Unavailable,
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

fn open_read_only(path: &Path, deadline: Instant) -> Result<Connection, AntigravityReadError> {
    if Instant::now() >= deadline {
        return Err(AntigravityReadError::TimedOut);
    }
    match File::open(path) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(AntigravityReadError::PermissionDenied);
        }
        Err(_) => return Err(AntigravityReadError::Unavailable),
    }
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| database_error(error, AntigravityReadError::Unavailable))?;
    connection
        .busy_timeout(DATABASE_BUSY_TIMEOUT)
        .map_err(|error| database_error(error, AntigravityReadError::Unavailable))?;
    // A busy timeout only bounds lock waits. The progress handler also bounds
    // a CPU-heavy plan such as an unindexed vendor sort, so the catalog's
    // per-source deadline remains true even for a pathological database.
    connection.progress_handler(10_000, Some(move || Instant::now() >= deadline));
    Ok(connection)
}

fn database_error(error: Error, fallback: AntigravityReadError) -> AntigravityReadError {
    match error {
        Error::SqliteFailure(sqlite, _) if sqlite.code == ErrorCode::OperationInterrupted => {
            AntigravityReadError::TimedOut
        }
        _ => fallback,
    }
}

fn ensure_database(path: &Path) -> Result<(), AntigravityReadError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Ok(_) => Err(AntigravityReadError::IncompatibleSchema),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(AntigravityReadError::Missing)
        }
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(AntigravityReadError::PermissionDenied)
        }
        Err(_) => Err(AntigravityReadError::Unavailable),
    }
}

/// Parse one unambiguous absolute local workspace URI.
///
/// An absent, malformed, remote, relative, or ambiguous URI does not name a
/// project. Returning `None` is intentional: falling back to home turns bad
/// vendor data into an incorrectly attributed session.
fn parse_workspace_directory(raw: &str) -> Option<PathBuf> {
    let values: Vec<String> = match serde_json::from_str::<Value>(raw).ok()? {
        Value::String(value) => vec![value],
        Value::Array(values) => values
            .into_iter()
            .map(|value| value.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>()?,
        _ => return None,
    };
    if values.is_empty() {
        return None;
    }

    let mut directory: Option<PathBuf> = None;
    for value in values {
        let url = reqwest::Url::parse(&value).ok()?;
        if url.scheme() != "file" {
            return None;
        }
        let candidate = url.to_file_path().ok()?;
        if !candidate.is_absolute() {
            return None;
        }
        match &directory {
            Some(existing) if existing != &candidate => return None,
            Some(_) => {}
            None => directory = Some(candidate),
        }
    }
    directory
}

fn has_usable_timestamp(timestamp: i64) -> bool {
    let latest = chrono::Utc::now().timestamp();
    (MIN_USABLE_UNIX_SECONDS..=latest).contains(&timestamp)
}

/// Read every valid summary, newest first, with an explicit bounded result.
pub fn list_sessions(
    home: &Path,
    deadline: Instant,
) -> Result<AntigravityRead, AntigravityReadError> {
    let path = db_path(home);
    ensure_database(&path)?;

    let connection = open_read_only(&path, deadline)?;
    // A missing table or any renamed required column is an incompatible source,
    // not an invitation to probe other undocumented tables.
    let mut statement = connection
        .prepare(
            "SELECT CASE WHEN length(conversation_id) BETWEEN 1 AND 128 THEN conversation_id END, \
                    CASE WHEN length(title) <= ?1 THEN title END, \
                    CASE WHEN length(workspace_uris) BETWEEN 1 AND ?2 THEN workspace_uris END, \
                    CAST(strftime('%s', last_modified_time) AS INTEGER) \
             FROM conversation_summaries \
             ORDER BY last_modified_time DESC LIMIT ?3",
        )
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
    let rows = statement
        .query_map(
            params![
                MAX_TITLE_BYTES as i64,
                MAX_WORKSPACE_URIS_BYTES as i64,
                (MAX_SESSIONS_PER_REFRESH + 1) as i64
            ],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            },
        )
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;

    let mut result = AntigravityRead::default();
    for row in rows {
        if Instant::now() >= deadline {
            return Err(AntigravityReadError::TimedOut);
        }
        let (id, title, uris, updated_at) =
            row.map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
        if result.examined >= MAX_SESSIONS_PER_REFRESH {
            result.limited = true;
            break;
        }
        result.examined += 1;
        let Some(session_id) = id.as_deref().and_then(validated_session_id) else {
            result.omitted += 1;
            continue;
        };
        let Some(directory) = uris.as_deref().and_then(parse_workspace_directory) else {
            result.omitted += 1;
            continue;
        };
        let Some(updated_at) = updated_at.filter(|timestamp| has_usable_timestamp(*timestamp))
        else {
            result.omitted += 1;
            continue;
        };
        result.facts.push(AntigravitySessionFact {
            session_id: session_id.to_string(),
            title: title.and_then(|title| (!title.trim().is_empty()).then_some(title)),
            directory,
            updated_at,
        });
    }
    Ok(result)
}

/// Re-read one summary's workspace immediately before a resume.
///
/// This deliberately selects only the reviewed workspace column. It never
/// opens opaque trajectory data and it never trusts a session identifier after
/// its source record has disappeared or moved to another working copy.
pub fn session_directory(
    home: &Path,
    session_id: &str,
) -> Result<Option<PathBuf>, AntigravityReadError> {
    let Some(session_id) = validated_session_id(session_id) else {
        return Err(AntigravityReadError::IncompatibleSchema);
    };
    let path = db_path(home);
    ensure_database(&path)?;
    let connection = open_read_only(&path, Instant::now() + RESUME_QUERY_TIMEOUT)?;
    let workspace_uris = connection
        .query_row(
            "SELECT CASE WHEN length(workspace_uris) BETWEEN 1 AND ?2 THEN workspace_uris END \
             FROM conversation_summaries WHERE conversation_id=?1 LIMIT 1",
            params![session_id, MAX_WORKSPACE_URIS_BYTES as i64],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|error| database_error(error, AntigravityReadError::IncompatibleSchema))?;
    Ok(workspace_uris
        .flatten()
        .and_then(|uris| parse_workspace_directory(&uris)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_workspace_uri_never_falls_back_to_home() {
        assert_eq!(
            parse_workspace_directory(r#"["file:///Users/example/Desktop/vox"]"#),
            Some(PathBuf::from("/Users/example/Desktop/vox"))
        );
        assert_eq!(parse_workspace_directory(""), None);
        assert_eq!(
            parse_workspace_directory(r#"["https://example.test/vox"]"#),
            None
        );
        assert_eq!(
            parse_workspace_directory(
                r#"["file:///Users/example/one", "file:///Users/example/two"]"#
            ),
            None
        );
    }

    #[test]
    fn invalid_timestamp_is_not_session_evidence() {
        assert!(!has_usable_timestamp(0));
        assert!(!has_usable_timestamp(MIN_USABLE_UNIX_SECONDS - 1));
        assert!(has_usable_timestamp(chrono::Utc::now().timestamp()));
    }

    #[test]
    fn validates_session_ids() {
        assert!(validated_session_id("16ad7cc1-f2cd-452c-bb10-e4983f2e54b4").is_some());
        assert!(validated_session_id("--dangerous").is_none());
        assert!(validated_session_id("").is_none());
    }

    #[test]
    fn valid_summaries_are_admitted_while_future_timestamps_are_omitted() {
        let home = std::env::temp_dir().join(format!(
            "exec-antigravity-reader-{}",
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
                "CREATE TABLE conversation_summaries( \
                   conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT);",
            )
            .expect("schema");
        let workspace_uri = format!("[\"file://{}\"]", workspace.display());
        connection
            .execute(
                "INSERT INTO conversation_summaries \
                 (conversation_id,title,workspace_uris,last_modified_time) \
                 VALUES(?1,NULL,?2,datetime('now'))",
                params!["conversation-valid", workspace_uri],
            )
            .expect("valid summary");
        connection
            .execute(
                "INSERT INTO conversation_summaries \
                 (conversation_id,title,workspace_uris,last_modified_time) \
                 VALUES(?1,NULL,?2,datetime('now', '+1 hour'))",
                params!["conversation-invalid", workspace_uri],
            )
            .expect("future summary");
        drop(connection);

        let read =
            list_sessions(&home, Instant::now() + Duration::from_secs(1)).expect("read summaries");

        assert_eq!(read.examined, 2);
        assert_eq!(read.facts.len(), 1);
        assert_eq!(read.facts[0].session_id, "conversation-valid");
        assert_eq!(read.omitted, 1);
        let _ = std::fs::remove_dir_all(home);
    }
}
