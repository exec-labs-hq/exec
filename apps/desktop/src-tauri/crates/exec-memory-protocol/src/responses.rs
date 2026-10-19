//! Response payloads from memory.sock and memory-ingest.sock.

use serde::{Deserialize, Serialize};

use crate::chat_processing::ChatProcessing;
use crate::errors::MemoryProtocolError;
use crate::events::MemoryEvent;
use crate::processing::{ProcessingStatus, ProjectSummary};
use crate::steps::{CurationStep, IntakeStep};
use crate::types::*;
use crate::MemorySettings;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryResponse {
    pub request_id: String,
    pub result: Result<MemoryResult, MemoryProtocolError>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "snake_case")]
pub enum MemoryResult {
    Health(ServiceHealth),
    Overview(MemoryOverview),

    // Memories
    Retrieve(crate::RetrievePage),
    NotesOverview(crate::NotesOverview),
    Search(MemorySearchPage),
    GetMemory(MemoryDetail),
    CreateMemory(MemoryRecord),
    UpdateMemory(MemoryRecord),
    ArchiveMemory(MemoryRecord),
    RestoreMemory(MemoryRecord),
    ListMemories(MemoryPage),
    Projects(Vec<ProjectSummary>),
    SubmitFeedback,
    IntakeStep(IntakeStep),
    CurationStep(CurationStep),
    CurationWorkAvailable(bool),
    ProcessingStatus(ProcessingStatus),
    ChatProcessing(Vec<ChatProcessing>),
    Ack,
    MemorySettings(MemorySettings),

    // Candidates
    ListCandidates(CandidatePage),
    GetCandidate(CandidateDetail),
    UpdateCandidate(MemoryCandidateRecord),
    ApproveCandidate(MemoryRecord),
    DismissCandidate,

    // Trajectories
    ListTrajectories(TrajectoryPage),
    GetTrajectory(TrajectoryDetail),
    // Sources
    ListSources(Vec<SourceDescriptor>),
    ConfigureSource(SourceDescriptor),
    RefreshSource(SourceDescriptor),
    DeleteSourceData,
    ConfigureSourceMcp(SourceMcpConfigResult),

    // Imports / Maintenance / Synchronization
    StartSync(AggregateSyncStatus),
    CancelSync(AggregateSyncStatus),
    GetSyncStatus(AggregateSyncStatus),
    StartImport(ImportStatus),
    CancelImport(ImportStatus),
    GetImportStatus(ImportStatus),
    StartReindex,

    // Ingest socket responses
    SubmitBatch {
        accepted: usize,
        deduplicated: usize,
    },
    Limits(ProtocolLimits),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemorySearchPage {
    pub results: Vec<MemorySearchResultItem>,
    pub next_cursor: Option<String>,
    pub truncated: bool,
    /// Matches before the relevance floor, capped by the search candidate bound.
    pub total_matches: usize,
    pub refine_hint: Option<String>,
    pub known_labels: Vec<String>,
    pub reranked: bool,
    pub project: Option<ProjectSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryPage {
    pub memories: Vec<MemoryRecord>,
    pub counts: MemoryListCounts,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryListCounts {
    pub active: usize,
    pub archived: usize,
    pub all: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryDetail {
    pub memory: MemoryRecord,
    pub evidence: Vec<MemoryEvidenceItem>,
    pub events: Vec<MemoryEvent>,
    /// The rating a person currently holds for this memory, if any.
    #[serde(default)]
    pub person_feedback: Option<FeedbackRating>,
    #[serde(default)]
    pub recovery_conflicts: Vec<crate::MemoryRecoveryConflict>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CandidatePage {
    pub candidates: Vec<MemoryCandidateRecord>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CandidateDetail {
    pub candidate: MemoryCandidateRecord,
    pub evidence: Vec<MemoryEvidenceItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryPage {
    pub trajectories: Vec<TrajectoryRecord>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryDetail {
    /// The session record; sent with the first page only.
    #[serde(default)]
    pub trajectory: Option<TrajectoryRecord>,
    pub events: Vec<TrajectoryEventRecord>,
    /// Present when more events follow this page.
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolLimits {
    pub max_batch_events: usize,
    pub max_string_bytes: usize,
    pub soft_quota_bytes: u64,
    pub hard_quota_bytes: u64,
}
