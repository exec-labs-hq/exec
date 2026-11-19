use super::process::{api, unavailable, Budget};
use super::repository::{number, oid, text};
use super::{actions::require_head, query};
use crate::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestFileRequest {
    pub number: u64,
    pub path: String,
    pub head_oid: String,
}

pub(super) fn patch_result(file: &Value) -> Value {
    match file["patch"]
        .as_str()
        .filter(|patch| patch.len() <= 512 * 1024)
    {
        Some(patch) => json!({"patch":patch,"tooLarge":false}),
        None if file["changes"].as_u64() == Some(0) => json!({"patch":"","tooLarge":false}),
        None => json!({"patch":"","tooLarge":true}),
    }
}

pub async fn file_patch(
    root: &Path,
    request: &PullRequestFileRequest,
    repository: &str,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    number(request.number)?;
    oid(&request.head_oid)?;
    text(&request.path, 4096, true)?;
    super::super::safe_relative_path(&request.path)?;
    let current =
        query::pull_request(root, repository, request.number, "headRefOid", budget).await?;
    require_head(&current, &request.head_oid)?;
    // GitHub caps pull-request files at 3,000. Never pretend a partial list is complete.
    for page in 1..=100 {
        let response = api(
            root,
            "GET",
            &format!(
                "repos/{repository}/pulls/{}/files?per_page=30&page={page}",
                request.number
            ),
            None,
            budget,
        )
        .await?;
        let files = response.as_array().ok_or_else(unavailable)?;
        if let Some(file) = files
            .iter()
            .find(|file| file["filename"].as_str() == Some(&request.path))
        {
            let result = patch_result(file);
            let current =
                query::pull_request(root, repository, request.number, "headRefOid", budget).await?;
            require_head(&current, &request.head_oid)?;
            return Ok(result);
        }
        if files.len() < 30 {
            return Err(ServiceError::new(
                "github_file_missing",
                "This file is no longer in the pull request. Refresh its files before continuing.",
                true,
            ));
        }
    }
    Err(ServiceError::new(
        "github_diff_limit",
        "This pull request has too many files to preview here. Open it on GitHub to continue.",
        false,
    ))
}
