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

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags};
use serde_json::Value;

use super::{AgentExperience, ResumeContract, SessionSourceAdapter};

/// Stable key. Matches `OPENCODE_HARNESS_ID`, which is what joins a discovered
/// OpenCode session with an Exec conversation that already owns it.
pub const OPENCODE_PROVIDER_ID: &str = "opencode";

/// Sessions read per refresh. The table is tiny (single digits on real
/// machines); the bound keeps a pathological database from deciding memory.
const MAX_SESSIONS_PER_REFRESH: usize = 2_000;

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
        vec![db_path(home)
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| home.to_path_buf())]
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

fn open_read_only(path: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| error.to_string())
        .and_then(|connection| {
            connection
                .busy_timeout(std::time::Duration::from_millis(500))
                .map_err(|error| error.to_string())?;
            Ok(connection)
        })
}

/// Every session in the database, newest first, bounded.
pub fn list_sessions(home: &Path) -> Result<Vec<OpenCodeSessionFact>, String> {
    let path = db_path(home);
    let connection = open_read_only(&path)?;
    let mut statement = connection
        .prepare(
            "SELECT id, directory, title, time_updated FROM session \
             ORDER BY time_updated DESC LIMIT ?1",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![MAX_SESSIONS_PER_REFRESH as i64], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut facts = Vec::new();
    for row in rows {
        let (id, directory, title, updated_ms) = row.map_err(|error| error.to_string())?;
        if validated_session_id(&id).is_none() {
            continue;
        }
        let directory = PathBuf::from(&directory);
        if !directory.is_absolute() {
            continue;
        }
        facts.push(OpenCodeSessionFact {
            session_id: id,
            title: (!title.trim().is_empty()).then_some(title),
            directory,
            updated_at: updated_ms.div_euclid(1_000),
        });
    }
    Ok(facts)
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
        assert!(list_sessions(&home).is_err());
        let _ = std::fs::remove_dir_all(&home);
    }
}
