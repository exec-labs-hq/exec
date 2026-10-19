//! What the memory engine is working on, and the project list, for the UI.

use serde::{Deserialize, Serialize};

use crate::chat_processing::ChatProcessing;

/// Background work that is not tied to one chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessingKind {
    Source,
    Index,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessingState {
    Running,
    Queued,
    Blocked,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessingStage {
    Checking,
    Writing,
    Comparing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

/// One import or search-index job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingItem {
    pub id: String,
    pub kind: ProcessingKind,
    pub title: String,
    pub harness_id: Option<String>,
    pub state: ProcessingState,
    pub progress: Option<Progress>,
    pub blocked_reason: Option<String>,
    pub next_try_at: Option<i64>,
    pub last_error_at: Option<i64>,
}

/// A chat with its identity and processing state, for list screens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingChat {
    pub native_session_id: String,
    pub harness_id: String,
    pub project_id: Option<String>,
    pub processing: ChatProcessing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WriterSummary {
    pub harness_id: String,
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LessonsToday {
    pub used: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingStatus {
    /// Chats needing attention, in progress or waiting to start, attention first, capped.
    pub chats: Vec<ProcessingChat>,
    /// Chats beyond the cap, so the list can say how many it left out.
    pub more_chats: usize,
    /// The most recently finished chats.
    pub recent: Vec<ProcessingChat>,
    pub background: Vec<ProcessingItem>,
    pub writer: Option<WriterSummary>,
    pub lessons_today: Option<LessonsToday>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSummary {
    pub project_id: String,
    pub display_name: String,
    pub memory_count: usize,
    pub candidate_count: usize,
    pub trajectory_count: usize,
    pub processing_count: usize,
}
