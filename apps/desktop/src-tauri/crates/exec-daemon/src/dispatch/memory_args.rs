//! Typed argument structures for memory dispatch operations.

use exec_memory_protocol::*;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct SearchArgs {
    pub query: Option<String>,
    pub task: Option<String>,
    pub project_id: Option<String>,
    pub labels: Option<Vec<String>>,
    pub status: Option<MemoryStatus>,
    pub include_global: Option<bool>,
    pub limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct IdArg {
    pub memory_id: String,
    pub project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ArchiveArgs {
    pub memory_id: String,
    pub read_ref: Option<NoteReadRef>,
    pub operation_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ResolutionArgs {
    pub operation_id: String,
    pub resolution_token: String,
    pub read_ref: NoteReadRef,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ListArgs {
    pub status: Option<MemoryStatus>,
    pub query: Option<String>,
    pub project_id: Option<String>,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct CandidateIdArg {
    pub candidate_id: String,
}

#[derive(Deserialize)]
pub(super) struct SourceIdArg {
    pub source_id: String,
}

#[derive(Deserialize)]
pub(super) struct TrajectoryIdArg {
    pub trajectory_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct TrajectoryEventsArgs {
    pub trajectory_id: String,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct CreateArgs {
    pub operation_id: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub applies_when: Option<String>,
    #[serde(default)]
    pub refs: Vec<String>,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
}

impl CreateArgs {
    pub(super) fn into_draft(self) -> (RawDraft, String) {
        let draft = RawDraft {
            title: self.title,
            lines: vec![self.body],
            labels: self.labels,
            applies_when: self.applies_when,
            refs: self.refs,
            scope_kind: self.scope_kind,
            scope_id: self.scope_id,
        };
        (draft, self.operation_id)
    }
}

#[derive(Deserialize)]
pub(super) struct PatchArgs {
    pub memory_id: String,
    pub read_ref: Option<NoteReadRef>,
    pub operation_id: Option<String>,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub applies_when: Option<String>,
    #[serde(default)]
    pub refs: Vec<String>,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
}

impl PatchArgs {
    pub(super) fn into_draft(self) -> (String, RawDraft, Option<NoteReadRef>, Option<String>) {
        let draft = RawDraft {
            title: self.title,
            lines: self.body.lines().map(str::to_string).collect(),
            labels: self.labels,
            applies_when: self.applies_when,
            refs: self.refs,
            scope_kind: self.scope_kind,
            scope_id: self.scope_id,
        };
        (self.memory_id, draft, self.read_ref, self.operation_id)
    }
}

#[derive(Deserialize)]
pub(super) struct QueueArgs {
    pub status: Option<CandidateStatus>,
    pub project_id: Option<String>,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct ApproveArgs {
    pub candidate_id: String,
    pub read_ref: Option<NoteReadRef>,
    pub operation_id: Option<String>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub scope_kind: Option<MemoryScopeKind>,
    pub scope_id: Option<String>,
    pub relation: Option<CandidateRelation>,
    pub target_memory_id: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct UpdateCandidateArgs {
    pub candidate_id: String,
    pub title: String,
    pub body: String,
    pub scope_kind: MemoryScopeKind,
    pub scope_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct TrajectoryListArgs {
    pub project_id: Option<String>,
    pub harness_id: Option<String>,
    pub outcome: Option<String>,
    pub query: Option<String>,
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct FeedbackArgs {
    pub memory_id: String,
    pub rating: FeedbackRating,
    pub note: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct ConnectSourceArgs {
    pub source_id: String,
    pub enabled: Option<bool>,
    pub content_level: Option<ContentLevel>,
}

#[derive(Deserialize, Default)]
pub(super) struct SyncArgs {
    pub source_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct SettingsPatchArgs {
    pub patch: SettingsPatch,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ProcessingStatusArgs {
    pub project_id: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct RetryProcessingArgs {
    pub job_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct ProcessingJobArgs {
    pub job_id: String,
}
