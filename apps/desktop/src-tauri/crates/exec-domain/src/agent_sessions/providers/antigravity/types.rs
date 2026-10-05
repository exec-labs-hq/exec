use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::super::{AgentExperience, ResumeContract, SessionSourceAdapter};

/// Stable canonical integration key.
pub const ANTIGRAVITY_PROVIDER_ID: &str = "antigravity";

pub const MAX_SESSIONS_PER_REFRESH: usize = 2_000;
pub const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800;
pub const MAX_TITLE_BYTES: usize = 4_096;
pub const MAX_WORKSPACE_URIS_BYTES: usize = 16 * 1024;
pub const DATABASE_BUSY_TIMEOUT: Duration = Duration::from_millis(500);
pub const RESUME_QUERY_TIMEOUT: Duration = Duration::from_secs(2);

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

    fn absorb(&self, _record: &Value, _header: &mut super::super::SessionHeader) {}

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

/// The readable JSONL transcript Antigravity keeps for one session.
///
/// `conversations/<id>.db` is the live store and is not human readable; the
/// transcript beside the session's `brain` folder is. The full log is preferred.
/// Returns `None` for an id that is not a safe file name or has no transcript.
pub fn transcript_path(home: &Path, session_id: &str) -> Option<PathBuf> {
    let session_id = super::validated_session_id(session_id)?;
    let logs = home
        .join(".gemini/antigravity-cli/brain")
        .join(session_id)
        .join(".system_generated/logs");
    ["transcript_full.jsonl", "transcript.jsonl"]
        .into_iter()
        .map(|name| logs.join(name))
        .find(|path| path.is_file())
}

/// One source-backed Antigravity session fact.
#[derive(Debug, Clone)]
pub struct AntigravitySessionFact {
    pub session_id: String,
    pub title: Option<String>,
    pub directory: PathBuf,
    pub updated_at: i64,
}

/// Counts accompany facts so invalid source rows stay observable.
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
