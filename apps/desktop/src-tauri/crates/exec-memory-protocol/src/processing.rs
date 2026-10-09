//! What the memory engine is working on, and the project list, for the UI.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessingKind {
    Chat,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingItem {
    pub id: String,
    /// The underlying trajectory for chat work. Queue jobs may be retried or
    /// replaced, so callers must not infer this from `id`.
    pub trajectory_id: Option<String>,
    pub kind: ProcessingKind,
    pub title: String,
    pub harness_id: Option<String>,
    pub project_id: Option<String>,
    pub state: ProcessingState,
    pub stage: Option<ProcessingStage>,
    pub progress: Option<Progress>,
    pub blocked_reason: Option<String>,
    pub next_try_at: Option<i64>,
    pub last_error_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingResult {
    pub id: String,
    pub title: String,
    pub finished_at: i64,
    pub suggested: usize,
    pub already_known: bool,
    pub blocked_by_archive: bool,
    pub nothing_reusable: bool,
    pub gate_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessingCounts {
    pub running: usize,
    pub queued: usize,
    pub blocked: usize,
    pub failed: usize,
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
    pub items: Vec<ProcessingItem>,
    pub recent: Vec<ProcessingResult>,
    pub counts: ProcessingCounts,
    pub backlog_remaining: Option<usize>,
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
