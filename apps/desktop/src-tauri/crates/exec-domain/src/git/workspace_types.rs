use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub is_repository: bool,
    pub has_remote: bool,
    pub revision: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u64,
    pub behind: u64,
    pub files: Vec<WorkspaceFile>,
    pub branches: Vec<WorkspaceBranch>,
    pub commits: Vec<WorkspaceCommit>,
    pub stashes: Vec<WorkspaceStash>,
    pub operation: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub index_status: String,
    pub worktree_status: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBranch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCommit {
    pub oid: String,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStash {
    pub reference: String,
    pub subject: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAction {
    #[serde(flatten)]
    pub operation: WorkspaceOperation,
    pub expected_revision: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceOperation {
    Initialize,
    Stage { paths: Vec<String> },
    Unstage { paths: Vec<String> },
    Discard { paths: Vec<String> },
    Commit { message: String },
    Fetch,
    Pull,
    Push,
    SwitchBranch { branch: String },
    CreateBranch { branch: String },
    RenameBranch { branch: String },
    Rebase { base: String },
    StashSave { message: String },
    StashApply { reference: String },
    StashPop { reference: String },
    StashDrop { reference: String },
    ContinueOperation,
    AbortOperation,
}
