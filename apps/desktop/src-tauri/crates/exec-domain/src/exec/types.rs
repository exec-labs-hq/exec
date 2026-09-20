//! Public wire contracts and private durable-revision records.

use super::*;

pub const MAX_DOCUMENTS: usize = 512;
pub const MAX_LOGICAL_PATH_BYTES: usize = 512;
pub const MAX_BODY_BYTES: usize = 65_536;
pub const MAX_AI_REVIEW_BYTES: u64 = 256 * 1024;
pub const MAX_AI_REVIEW_COMMENTS: usize = 200;
pub(crate) const GOALS_DIR: &str = "goals";
pub const MAX_EXEC_GITIGNORE_BYTES: u64 = 64 * 1024;
pub const IMPLEMENTATION_SNAPSHOT_IGNORE_RULE: &str = "goals/*/implementation-snapshots/";
pub const EXEC_CONFIG: &str = "{\n  \"schemaVersion\": 2\n}\n";
pub const EXEC_README: &str = "# Exec goal workspace\n\nWork on the mutable `goals/<slug>/plan.md` draft.\nConfirm creates an immutable revision.\nImplementation snapshots are local worktree context and are ignored by Git.\nTask progress belongs in `goals/<slug>/progress/tasks/`, never in a revision.\nUse the stable `<!-- exec:task=<id> -->` marker in every task progress file.\nHuman review lives in `goals/<slug>/notes.md`, which Exec generates from the plan's comment threads.\n";
pub const MANAGED_BLOCK_START: &str = "<!-- BEGIN EXEC (managed) -->";
pub const MANAGED_BLOCK_END: &str = "<!-- END EXEC (managed) -->";
pub const MANAGED_BLOCK: &str = "<!-- BEGIN EXEC (managed) -->\n## Exec goal files\n\nPlan drafts live in `.exec/goals/<slug>/plan.md`.\nRead `.exec/goals/<slug>/notes.md` for the team's review comments on that plan; `plan.md` is the spec, notes.md is the conversation about it.\nNever edit `.exec/goals/<slug>/notes.md`: Exec regenerates it and your edits are overwritten.\nDo not edit immutable files under `.exec/goals/<slug>/revisions/` or local implementation snapshots under `.exec/goals/<slug>/implementation-snapshots/`.\nImplementation snapshots are ignored by Git and are removed when their implementation worktree is archived.\nRecord task completion only in `.exec/goals/<slug>/progress/tasks/` and preserve each `exec:task` marker.\n<!-- END EXEC (managed) -->";

// --- request/response shapes -------------------------------------------------

/// One immutable document in the snapshot (plan.md, a PRD, or a task definition).
#[derive(Debug, Clone, Deserialize)]
pub struct PublishDocument {
    pub logical_path: String,
    pub kind: String,
    #[serde(default)]
    pub exec_task_id: Option<String>,
    pub body: String,
}

/// One implementation/verification checklist item mirrored to the index.
#[derive(Debug, Clone, Deserialize)]
pub struct PublishSubPlan {
    pub exec_task_id: String,
    pub title: String,
    pub position: i32,
    pub kind: String,
}

/// The disk facts a publish produced, plus whether the index accepted them.
#[derive(Debug, Clone, Serialize)]
pub struct PublishResult {
    pub plan_revision_id: String,
    pub aggregate_digest: String,
    pub tree_hash: String,
    pub indexed: bool,
    /// Present when the disk write succeeded but indexing did not; the caller can
    /// retry `exec_reindex` without republishing.
    pub index_error: Option<String>,
}

/// The current digest returned after a guarded local draft save.
///
/// A draft lives only in the worktree until Confirm publishes an immutable
/// revision. The caller must present the digest it originally read so an agent
/// or a second editor cannot silently overwrite a newer local edit.
#[derive(Debug, Clone, Serialize)]
pub struct WorkingPlanResult {
    pub digest: String,
}

/// A mutable draft read from the root-level plan area.
#[derive(Debug, Clone, Serialize)]
pub struct WorkingPlanReadResult {
    pub body: Option<String>,
    pub digest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScaffoldResult {
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanContentDriftResult {
    pub confirmed: bool,
    pub content_drift: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewPreparation {
    pub relative_path: String,
    pub plan_revision_id: String,
    pub plan_digest: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AIProposalResult {
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanWorktreeBindingResult {
    pub plan_id: String,
    pub slug: Option<String>,
    pub thread_id: String,
    pub worktree_path: String,
}

/// A plan directory found checked out in a repository worktree.
///
/// This is what the workspace is demonstrably about, independent of whether a
/// device-local binding row happens to exist for it. `plan_id` is present only
/// when the checkout carries a revision manifest; otherwise the renderer
/// resolves the plan by `slug` against the plan index it already holds.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreePlanResult {
    pub thread_id: String,
    pub worktree_path: String,
    pub slug: String,
    pub plan_id: Option<String>,
}

/// The device-local implementation workspace for one plan. The cloud never
/// receives this machine path or thread identity.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanImplementationWorktreeResult {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub confirmed_plan_revision_id: String,
}

#[derive(Debug, Clone)]
pub struct RecoveredBinding {
    pub plan_id: String,
    pub slug: String,
    pub thread_id: String,
    pub worktree_path: String,
}

#[derive(Debug, Clone)]
pub struct PreparedDoc {
    pub logical_path: String,
    pub kind: String,
    pub exec_task_id: Option<String>,
    pub body: String,
    pub digest: String,
}

#[derive(Serialize, Deserialize)]
pub struct ManifestMember {
    #[serde(rename = "logicalPath")]
    pub logical_path: String,
    pub kind: String,
    #[serde(rename = "execTaskId")]
    pub exec_task_id: Option<String>,
    pub digest: String,
}

#[derive(Serialize, Deserialize)]
pub struct ManifestSubPlan {
    #[serde(rename = "execTaskId")]
    pub exec_task_id: String,
    pub title: String,
    pub position: i32,
    pub kind: String,
}

#[derive(Serialize, Deserialize)]
pub struct Manifest {
    #[serde(rename = "planId")]
    pub plan_id: String,
    #[serde(rename = "planRevisionId")]
    pub plan_revision_id: String,
    pub slug: String,
    #[serde(rename = "aggregateDigest")]
    pub aggregate_digest: String,
    #[serde(rename = "treeHash")]
    pub tree_hash: String,
    pub members: Vec<ManifestMember>,
    #[serde(rename = "subPlans")]
    pub sub_plans: Vec<ManifestSubPlan>,
}
