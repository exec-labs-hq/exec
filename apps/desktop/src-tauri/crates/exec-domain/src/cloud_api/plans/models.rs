use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
pub struct CreateBody<'a> {
    pub id: &'a str,
    #[serde(rename = "canonicalRemote")]
    pub canonical_remote: &'a str,
    #[serde(rename = "repositoryOrigin")]
    pub repository_origin: &'a str,
    #[serde(rename = "repositoryName")]
    pub repository_name: &'a str,
    pub title: &'a str,
    pub slug: &'a str,
    pub branch: &'a str,
    #[serde(rename = "baseCommit")]
    pub base_commit: &'a str,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewCommentPayload {
    pub id: String,
    pub section: String,
    pub selection: String,
    pub severity: String,
    pub body: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub suggested_fix: String,
}

/// One ordered reviewer inside a submission.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AIReviewBatchReviewer {
    pub run_id: String,
    pub harness_id: String,
    pub model_id: String,
}
