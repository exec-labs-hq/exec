use serde::{Deserialize, Serialize};

use super::ChangeEntry;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceHistoryRequest {
    pub skip: u32,
    pub limit: u32,
    pub all_refs: bool,
    pub expected_head: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceHistoryPage {
    pub commits: Vec<WorkspaceHistoryCommit>,
    pub has_more: bool,
    pub head: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceHistoryCommit {
    pub oid: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceCompareRequest {
    pub base: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceComparison {
    pub base_oid: String,
    pub head_oid: String,
    pub merge_base: String,
    pub files: Vec<ChangeEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceCommitDiffRequest {
    pub oid: String,
    pub path: Option<String>,
    pub base_oid: Option<String>,
}
