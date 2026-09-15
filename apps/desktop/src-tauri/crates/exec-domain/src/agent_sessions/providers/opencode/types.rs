use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::super::{AgentExperience, ResumeContract, SessionSourceAdapter};

/// Stable key. Matches the harness id used to join discovered sessions.
pub const OPENCODE_PROVIDER_ID: &str = "opencode";

pub const MAX_SESSIONS_PER_REFRESH: usize = 2_000;
pub const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800;
pub const MAX_TITLE_BYTES: usize = 4_096;
pub const MAX_DIRECTORY_BYTES: usize = 4_096;
pub const DATABASE_BUSY_TIMEOUT: Duration = Duration::from_millis(500);
pub const RESUME_QUERY_TIMEOUT: Duration = Duration::from_secs(2);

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
        false
    }

    fn absorb(&self, _record: &Value, _header: &mut super::super::SessionHeader) {}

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
