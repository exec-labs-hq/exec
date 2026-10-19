//! Request payloads for memory.sock and memory-ingest.sock.

use serde::{Deserialize, Serialize};

use crate::draft::RawDraft;
use crate::judge_types::{JudgeAnswers, JudgeError};
use crate::outcomes::AgentDecision;
use crate::steps::StepState;
use crate::types::*;
use crate::{
    Actor, CheckedWrite, CheckoutContext, NoteReadRef, RetrievalScope, RetrieveRequest,
    SettingsPatch, Via,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryRequest {
    pub version: u32,
    pub request_id: String,
    /// How long the caller is willing to wait for the response, in
    /// milliseconds. It is a wait limit, not a cancellation guarantee.
    ///
    /// The server never starts a write after the deadline has passed and
    /// answers `Timeout` instead, in which case nothing was written. A write
    /// that started before the deadline always runs to completion and returns
    /// its real result, even if the caller has already stopped waiting.
    /// A caller that times out or loses the connection therefore does not know
    /// whether the write committed, and must retry only idempotent requests.
    /// Ingest is idempotent: events are deduplicated by `logical_key`.
    pub deadline_ms: u64,
    pub op: MemoryOp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", content = "payload", rename_all = "snake_case")]
pub enum MemoryOp {
    Health,
    OwnedHealth {
        owner_token: String,
    },
    Overview,

    // Memories
    Retrieve {
        request: RetrieveRequest,
        #[serde(default)]
        checkout: Option<CheckoutContext>,
    },
    NotesOverview {
        scope: RetrievalScope,
        project_id: Option<String>,
        #[serde(default)]
        checkout: Option<CheckoutContext>,
    },
    Search {
        query: String,
        task: Option<String>,
        #[serde(alias = "project")]
        project_id: Option<String>,
        labels: Vec<String>,
        status: Option<MemoryStatus>,
        include_global: bool,
        limit: Option<usize>,
        #[serde(default)]
        checkout: Option<CheckoutContext>,
    },
    /// Trusted observation emitted when a session or ingest producer resolves a project.
    ObserveProject {
        project_id: String,
        display_name: String,
        /// Trusted bridge from a historical repository UUID to this canonical scope.
        #[serde(default)]
        legacy_scope_id: Option<String>,
        #[serde(default)]
        root_path: Option<String>,
    },
    ListProjects,
    GetMemory {
        #[serde(default)]
        checkout: Option<CheckoutContext>,
        memory_id: String,
        project_id: Option<String>,
    },
    CreateMemory {
        operation_id: String,
        draft: RawDraft,
    },
    UpdateMemory {
        #[serde(default)]
        read_ref: Option<NoteReadRef>,
        #[serde(default)]
        operation_id: Option<String>,
        memory_id: String,
        draft: RawDraft,
    },
    ArchiveMemory {
        #[serde(default)]
        read_ref: Option<NoteReadRef>,
        #[serde(default)]
        operation_id: Option<String>,
        memory_id: String,
    },
    RestoreMemory {
        #[serde(default)]
        read_ref: Option<NoteReadRef>,
        #[serde(default)]
        operation_id: Option<String>,
        memory_id: String,
    },
    ResolveMemoryConflict {
        operation_id: String,
        resolution_token: String,
        read_ref: NoteReadRef,
    },
    ListMemories {
        status: Option<MemoryStatus>,
        query: Option<String>,
        project_id: Option<String>,
        limit: Option<usize>,
        cursor: Option<String>,
    },
    SubmitFeedback {
        memory_id: String,
        rating: FeedbackRating,
        note: Option<String>,
    },
    /// Start a direct memory intake. The daemon either returns an outcome or,
    /// once the judge executor is enabled, an opaque step for the caller.
    IntakePrepare {
        #[serde(default)]
        context: Option<CheckedWrite>,
        draft: RawDraft,
        actor: Actor,
        via: Via,
        decision: Option<AgentDecision>,
        /// Resolved target of the `decide` alias. The daemon obtains this from
        /// the authenticated gateway; memoryd uses it only to isolate cache
        /// entries when that alias changes.
        judge_model: Option<String>,
    },
    /// Continue an intake step after exec-daemon executes the requested judge work.
    IntakeContinue {
        #[serde(default)]
        context: Option<CheckedWrite>,
        state: StepState,
        result: Result<JudgeAnswers, JudgeError>,
    },

    // Background curation (daemon driver and Console Processing view)
    CurationNext {
        /// The resolved target behind `decide`, supplied by exec-daemon so
        /// classifier-cache entries remain invalidated when the alias moves.
        judge_model: Option<String>,
    },
    /// A bounded scheduler probe that mirrors the curation lease predicate.
    HasCurationWork,
    CurationReport {
        job_id: String,
        stage: crate::steps::Stage,
        report_token: String,
        result: crate::steps::StageResult,
    },
    CurationHeartbeat {
        job_id: String,
    },
    MarkCompleted {
        harness_id: String,
        native_session_id: Option<String>,
        project_id: Option<String>,
        at_ms: i64,
    },
    GetProcessingStatus {
        project_id: Option<String>,
    },
    /// Processing state for up to `MAX_CHAT_PROCESSING_IDS` chats.
    GetChatProcessing {
        trajectory_ids: Vec<String>,
    },
    ProcessChat {
        trajectory_id: String,
    },
    SkipChat {
        trajectory_id: String,
    },
    /// Retries a failed search-index job.
    RetryIndexJob {
        job_id: String,
    },

    // Local settings
    GetMemorySettings,
    UpdateMemorySettings {
        patch: SettingsPatch,
    },

    // Candidates
    ListCandidates {
        status: Option<CandidateStatus>,
        project_id: Option<String>,
        limit: Option<usize>,
        cursor: Option<String>,
    },
    GetCandidate {
        candidate_id: String,
    },
    UpdateCandidate {
        candidate_id: String,
        title: String,
        body: String,
        scope_kind: MemoryScopeKind,
        scope_id: Option<String>,
    },
    ApproveCandidate {
        #[serde(default)]
        read_ref: Option<NoteReadRef>,
        #[serde(default)]
        operation_id: Option<String>,
        candidate_id: String,
        title: Option<String>,
        body: Option<String>,
        scope_kind: Option<MemoryScopeKind>,
        scope_id: Option<String>,
        /// The reviewer's explicit resolution of a scan-discovered relation.
        /// Only `new`, `adds_detail`, and `replaces` are accepted.
        relation: Option<CandidateRelation>,
        /// An optional replacement for the scan-selected target. It must be
        /// visible in the candidate's final scope.
        target_memory_id: Option<String>,
    },
    DismissCandidate {
        candidate_id: String,
    },

    // Trajectories
    ListTrajectories {
        project_id: Option<String>,
        harness_id: Option<String>,
        outcome: Option<String>,
        /// Free text matched against titles, session ids, agents and event text.
        #[serde(default)]
        query: Option<String>,
        limit: Option<usize>,
        cursor: Option<String>,
    },
    GetTrajectory {
        trajectory_id: String,
        /// Events per page. The daemon applies a default and a hard cap.
        #[serde(default)]
        limit: Option<usize>,
        /// Opaque `next_cursor` of the previous page; absent for the first page.
        #[serde(default)]
        cursor: Option<String>,
    },
    // Sources
    ListSources,
    ConfigureSource {
        source_id: String,
        enabled: Option<bool>,
        content_level: Option<ContentLevel>,
    },
    RefreshSource {
        source_id: String,
    },
    DeleteSourceData {
        source_id: String,
    },
    ConfigureSourceMcp {
        source_id: String,
    },

    // Operations / Imports / Reindex / Synchronization
    StartSync {
        source_id: Option<String>,
    },
    CancelSync {
        source_id: Option<String>,
    },
    GetSyncStatus,
    StartImport {
        source_id: String,
    },
    CancelImport {
        source_id: String,
    },
    GetImportStatus {
        source_id: String,
    },
    StartReindex,

    // Ingest socket operations
    SubmitBatch {
        harness_id: String,
        native_session_id: String,
        project_id: Option<String>,
        events: Vec<RawIngestEvent>,
    },
    QueryLimits,
}
