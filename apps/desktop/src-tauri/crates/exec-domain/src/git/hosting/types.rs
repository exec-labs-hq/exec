use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestSnapshot {
    pub repository: String,
    pub default_branch: String,
    pub pull_request: Option<super::snapshot_types::PullRequestDetails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestPageRequest {
    pub number: u64,
    pub collection: Collection,
    pub cursor: String,
    pub thread_id: Option<String>,
    pub head_oid: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Collection {
    Comments,
    Reviews,
    Threads,
    Files,
    ThreadComments,
    Checks,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PullRequestAction {
    Create {
        title: String,
        body: String,
        base: String,
        draft: bool,
        head_oid: String,
    },
    Comment {
        number: u64,
        body: String,
    },
    Reply {
        number: u64,
        comment_id: u64,
        body: String,
    },
    Review {
        number: u64,
        event: ReviewEvent,
        body: String,
        head_oid: String,
    },
    ResolveThread {
        number: u64,
        thread_id: String,
        resolved: bool,
    },
    Merge {
        number: u64,
        method: MergeMethod,
        head_oid: String,
    },
    Ready {
        number: u64,
    },
    Close {
        number: u64,
    },
    Reopen {
        number: u64,
    },
    Edit {
        number: u64,
        title: String,
        body: String,
        expected_title: String,
        expected_body: String,
    },
    InlineComment {
        number: u64,
        path: String,
        line: u64,
        side: DiffSide,
        body: String,
        commit_oid: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReviewEvent {
    Comment,
    Approve,
    RequestChanges,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MergeMethod {
    Squash,
    Merge,
    Rebase,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum DiffSide {
    Left,
    Right,
}
