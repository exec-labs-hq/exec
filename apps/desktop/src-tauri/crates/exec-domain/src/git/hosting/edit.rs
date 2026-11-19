use super::process::{api, invalid, Budget};
use super::repository::{number, text};
use super::{query, types::PullRequestAction};
use crate::reliability::ServiceError;
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn unchanged(
    pr: &Value,
    expected_title: &str,
    expected_body: &str,
) -> Result<(), ServiceError> {
    if pr["title"].as_str() != Some(expected_title) || pr["body"].as_str() != Some(expected_body) {
        Err(ServiceError::new(
            "github_pr_changed",
            "This pull request was edited elsewhere. Refresh and review your draft before saving.",
            false,
        ))
    } else {
        Ok(())
    }
}

pub(super) async fn edit(
    root: &Path,
    repository: &str,
    request: &PullRequestAction,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    let PullRequestAction::Edit {
        number: n,
        title,
        body,
        expected_title,
        expected_body,
    } = request
    else {
        return Err(invalid());
    };
    number(*n)?;
    text(title, 256, true)?;
    text(body, 65_536, false)?;
    text(expected_title, 256, true)?;
    text(expected_body, 65_536, false)?;
    let current = query::pull_request(root, repository, *n, "title body", budget).await?;
    unchanged(&current, expected_title, expected_body)?;
    api(
        root,
        "PATCH",
        &format!("repos/{repository}/pulls/{n}"),
        Some(&json!({"title":title,"body":body})),
        budget,
    )
    .await
}
