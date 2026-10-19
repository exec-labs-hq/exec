//! Common models and enums for exec-memoryd protocol.

use serde::{Deserialize, Serialize};

use crate::actor::Actor;
pub use crate::source_types::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryScopeKind {
    Project,
    UserGlobal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryStatus {
    Active,
    Archived,
    Superseded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateStatus {
    Pending,
    Approved,
    Dismissed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateOrigin {
    Scan,
}

/// How strongly a session's own events back a suggested lesson.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfidenceLevel {
    High,
    Medium,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateRelation {
    New,
    AddsDetail,
    Replaces,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackRating {
    Helpful,
    Harmful,
    Incorrect,
    Outdated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceHealth {
    Ready,
    Syncing,
    Degraded,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_ref: Option<crate::NoteReadRef>,
    pub id: String,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
    pub title: String,
    /// The lines joined by newlines.
    pub body: String,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub refs: Vec<String>,
    pub status: MemoryStatus,
    pub revision: u32,
    pub confirmed_count: u32,
    pub archived_at: Option<i64>,
    pub superseded_by: Option<String>,
    /// The author of the `created` event.
    pub created_by: Actor,
    pub helpful_count: u32,
    pub harmful_count: u32,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_used_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryCandidateRecord {
    pub id: String,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub refs: Vec<String>,
    pub status: CandidateStatus,
    pub origin: CandidateOrigin,
    pub confidence: f64,
    /// The band `confidence` falls in.
    pub confidence_level: ConfidenceLevel,
    pub created_at: i64,
    pub reviewed_at: Option<i64>,
    pub source_trajectory_id: Option<String>,
    pub relation: CandidateRelation,
    pub target_memory_id: Option<String>,
    pub writer_harness_id: Option<String>,
    pub scores: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryEvidenceItem {
    pub id: String,
    pub memory_id: Option<String>,
    pub candidate_id: Option<String>,
    pub trajectory_id: Option<String>,
    pub event_id: Option<String>,
    pub summary: String,
    /// Redacted text of the referenced session event, when it still exists.
    #[serde(default)]
    pub excerpt: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub harness_id: Option<String>,
    #[serde(default)]
    pub occurred_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryRecord {
    pub id: String,
    pub harness_id: String,
    pub native_session_id: String,
    pub project_id: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub outcome: String,
    pub coverage: CoverageLevel,
    pub title: String,
    /// The first request a person typed, recovered from stored events.
    #[serde(default)]
    pub summary: Option<String>,
    pub visible_event_count: usize,
    /// Free curation signal score, when this chat has been evaluated.
    pub scan_points: Option<i64>,
    /// The completed L1-L3 result. It is already redacted before persistence.
    pub judgement: Option<serde_json::Value>,
    pub judged_at: Option<i64>,
    /// Where memory processing stands for this chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processing: Option<crate::chat_processing::ChatProcessing>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrajectoryEventRecord {
    pub id: String,
    pub trajectory_id: String,
    pub logical_key: String,
    pub sequence: u32,
    pub occurred_at: i64,
    pub event_kind: String,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub content_redacted: Option<String>,
    pub result_summary: Option<String>,
    pub outcome: Option<String>,
    pub truncated: bool,
    pub story_role: Option<String>,
    pub story_role_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemorySearchResultItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_ref: Option<crate::NoteReadRef>,
    pub memory_id: String,
    pub title: String,
    pub body: String,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub scope: MemoryScopeKind,
    pub scope_id: Option<String>,
    pub project_name: Option<String>,
    pub why_matched: Vec<String>,
    pub updated_at: i64,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RawIngestEvent {
    pub logical_key: String,
    pub sequence: u32,
    pub occurred_at: i64,
    pub event_kind: String,
    pub role: Option<String>,
    pub tool_name: Option<String>,
    pub visible_content: Option<String>,
    pub result_summary: Option<String>,
    pub outcome: Option<String>,
    pub metadata_json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryOverview {
    pub health: ServiceHealth,
    pub pending_candidate_count: usize,
    pub total_stored_bytes: u64,
    pub active_memory_count: usize,
    pub total_trajectory_count: usize,
    pub sync_state: Option<AggregateSyncStatus>,
    pub queued_source_count: usize,
    pub last_successful_sync_at: Option<i64>,
    pub processing_count: usize,
    pub attention_count: usize,
}
