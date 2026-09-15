use serde::{Deserialize, Serialize};

/// One row of `terminal_agent_definitions`, exactly as stored.
///
/// This is a storage record, not a domain type and not a renderer type. Argv
/// tokens stay JSON-encoded here so the store never becomes a place where the
/// launch contract can be reinterpreted; `terminal_agents` owns decoding them
/// back into a validated `Vec<String>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredTerminalAgent {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub program: String,
    pub launch_args_json: String,
    pub probe_args_json: String,
    pub enabled: bool,
    pub verified_at: Option<i64>,
    pub verified_version: Option<String>,
    pub schema_version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub id: String,
    pub name: String,
    pub path: String,
    pub base_branch: String,
    pub origin: String,
    pub remote_url: Option<String>,
    pub color: Option<String>,
    pub avatar_url: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub repository_id: Option<String>,
    pub kind: ThreadKind,
    pub title: String,
    pub branch: String,
    pub worktree_path: String,
    pub last_active: i64,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub state: String,
    pub archive_commit: Option<String>,
    pub archived_at: Option<i64>,
}

/// Per-user, device-local location of a cloud plan's materialized worktree.
/// This contains no organization content and is never sent to the API.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanWorktreeBinding {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanDraft {
    pub plan_id: String,
    pub body: String,
    pub digest: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalPlanRevision {
    pub revision_id: String,
    pub aggregate_digest: String,
    pub tree_hash: String,
    pub documents_json: String,
    pub sub_plans_json: String,
    pub base_branch: Option<String>,
    pub base_commit: Option<String>,
    pub planned_against_commit: Option<String>,
    pub working_tree_dirty: bool,
}

#[derive(Debug, Clone)]
pub struct RelocatableArtifact {
    pub id: String,
    pub conversation_id: String,
    pub sha256: String,
    pub storage_path: String,
    pub media_type: String,
    pub label: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct LegacyPlanScope {
    pub user_id: String,
    pub plan_id: String,
    pub worktree_path: String,
    pub repository_path: String,
}

#[derive(Debug, Clone)]
pub struct ManagedWorktreePath {
    pub user_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub repository: Repository,
    pub retired: bool,
}

/// Per-user, device-local association between one cloud plan and its visible
/// implementation workspace. This is intentionally separate from both the
/// editable plan worktree binding and the private planning scope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanImplementationWorktree {
    pub plan_id: String,
    pub thread_id: String,
    pub worktree_path: String,
    pub confirmed_plan_revision_id: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Why an implementation-worktree claim was not admitted.
///
/// The caller needs to distinguish an expected competing active claim from a
/// store failure. Collapsing those states makes an infrastructure fault look
/// like user work exists when it may not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanImplementationWorktreeClaimError {
    Conflict,
    ThreadUnavailable,
    Internal,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThreadKind {
    Repository,
    Task,
}

impl ThreadKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Repository => "repository",
            Self::Task => "task",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStore {
    pub version: i64,
    pub repositories: Vec<Repository>,
    pub threads: Vec<Thread>,
}
