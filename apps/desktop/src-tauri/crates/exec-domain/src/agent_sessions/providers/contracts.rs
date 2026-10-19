use std::path::{Path, PathBuf};

use serde_json::Value;

use super::super::types::AgentExperience;

/// What a bounded read of one session file yielded.
#[derive(Debug, Clone, Default)]
pub struct SessionHeader {
    /// The provider's own session id.
    pub provider_session_id: Option<String>,
    /// The working directory the session ran in. Required for matching.
    pub recorded_cwd: Option<PathBuf>,
    /// Provider-authored title, still unsanitized at this point.
    pub title: Option<String>,
    /// The first thing the person actually typed, still unsanitized.
    pub first_prompt: Option<String>,
    /// Session start, in seconds since the Unix epoch.
    pub created_at: Option<i64>,
    /// Identity depends on a companion file that has not been written yet.
    pub missing_companion: bool,
}

impl SessionHeader {
    /// A header is complete once it can be matched and resumed.
    pub fn is_complete(&self) -> bool {
        self.provider_session_id.is_some() && self.recorded_cwd.is_some()
    }

    /// Whether anything further in this file could improve the header.
    pub fn is_settled(&self) -> bool {
        self.is_complete() && (self.title.is_some() || self.first_prompt.is_some())
    }

    /// What this session should be called, best source first.
    pub fn best_title(&self) -> Option<&str> {
        self.title
            .as_deref()
            .or(self.first_prompt.as_deref())
            .map(str::trim)
            .filter(|text| !text.is_empty())
    }
}

/// How a provider's sessions are reopened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeContract {
    /// A Managed provider reopens its prior session through its compiled profile.
    ManagedAdapter,
    /// A reviewed argv template launches the named curated Terminal agent.
    TerminalAgent { curated_agent_id: &'static str },
}

/// One reviewed session source.
pub trait SessionSourceAdapter: Send + Sync {
    /// Stable key. Managed adapters use their harness id for the native join.
    fn provider_id(&self) -> &'static str;

    fn display_name(&self) -> &'static str;

    fn experience(&self) -> AgentExperience;

    /// Absolute session roots below the given home directory.
    fn roots(&self, home: &Path) -> Vec<PathBuf>;

    /// Whether a directory entry is one of this provider's session files.
    fn is_candidate(&self, file_name: &str) -> bool;

    /// Fold one record into the header being built.
    fn absorb(&self, record: &Value, header: &mut SessionHeader);

    /// Facts the agent keeps in a file beside the transcript instead of in it, such as a
    /// metadata file that names the working directory. Read once per candidate, before
    /// its records. The default reads nothing, so a transcript that carries its own
    /// identity needs no override.
    fn absorb_companion(&self, _transcript: &Path, _header: &mut SessionHeader) {}

    /// The first message the person typed, if this record is that message.
    fn first_prompt(&self, record: &Value) -> Option<String>;

    /// The opaque value Exec must retain to reopen this session.
    fn resume_locator(&self, _source_path: &Path, provider_session_id: &str) -> Option<String> {
        Some(provider_session_id.to_string())
    }

    fn resume(&self) -> ResumeContract;
}
