use super::types::PageInfo;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestDetails {
    pub number: u64,
    pub title: String,
    pub body: String,
    pub url: String,
    pub state: String,
    pub is_draft: bool,
    pub base_ref_name: String,
    pub head_ref_name: String,
    pub head_ref_oid: String,
    pub mergeable: String,
    pub review_decision: String,
    pub comments: Vec<PrComment>,
    pub reviews: Vec<PrReview>,
    pub threads: Vec<PrThread>,
    pub checks: Vec<PrCheck>,
    pub files: Vec<PrFile>,
    pub page_info: PullRequestPages,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PullRequestPages {
    pub comments: PageInfo,
    pub reviews: PageInfo,
    pub threads: PageInfo,
    pub checks: PageInfo,
    pub files: PageInfo,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrComment {
    pub id: String,
    pub database_id: Option<u64>,
    pub author: String,
    pub body: String,
    pub url: String,
    pub created_at: String,
    pub path: Option<String>,
    pub line: Option<u64>,
    pub diff_hunk: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrReview {
    pub id: String,
    pub author: String,
    pub body: String,
    pub state: String,
    pub submitted_at: String,
    pub url: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrThread {
    pub id: String,
    pub path: String,
    pub line: Option<u64>,
    pub is_resolved: bool,
    pub is_outdated: bool,
    pub comments: Vec<PrComment>,
    pub page_info: PageInfo,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCheck {
    pub id: String,
    pub name: String,
    pub status: String,
    pub conclusion: String,
    pub details_url: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrFile {
    pub path: String,
    pub additions: u64,
    pub deletions: u64,
    pub change_type: String,
    pub viewer_viewed_state: String,
}
