//! Where one chat stands in memory processing, computed once by the daemon.

use serde::{Deserialize, Serialize};

use crate::processing::{ProcessingStage, Progress};

/// What a person sees for one chat. Every surface renders this and nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatProcessingState {
    /// Queued, or not yet picked up by the automatic schedule.
    Waiting,
    Processing,
    NeedsYou,
    CouldntFinish,
    Skipped,
    Done,
}

/// What a finished run found. Present only for `Done` chats.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatProcessingResult {
    pub finished_at: i64,
    pub suggested: usize,
    pub already_known: bool,
    pub blocked_by_archive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatProcessing {
    pub trajectory_id: String,
    pub state: ChatProcessingState,
    pub stage: Option<ProcessingStage>,
    pub progress: Option<Progress>,
    /// A stable code the UI maps to plain language; never raw model text.
    pub reason: Option<String>,
    /// When automatic work resumes, in Unix seconds.
    pub next_try_at: Option<i64>,
    /// Whether `ProcessChat` would change anything right now.
    pub can_process: bool,
    /// Whether `SkipChat` would change anything right now.
    pub can_skip: bool,
    pub result: Option<ChatProcessingResult>,
    /// The chat gained messages after its last finished run.
    pub new_activity: bool,
}
