//! Workflow inspection is bound to the pull request's current head.
use super::{
    process::{api, gh_excerpt, invalid, Budget},
    query::pull_request,
    repository,
};
use crate::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PullRequestCheckLogRequest {
    pub number: u64,
    pub run_id: u64,
}

pub(super) fn validate_run(pr: &Value, run: &Value, repo: &str) -> Result<(), ServiceError> {
    if !pr["headRefOid"]
        .as_str()
        .is_some_and(|head| run["head_sha"].as_str() == Some(head))
        || !run
            .pointer("/repository/full_name")
            .and_then(Value::as_str)
            .is_some_and(|name| name.eq_ignore_ascii_case(repo))
    {
        return Err(ServiceError::new(
            "github_stale_check",
            "This check belongs to a different revision. Refresh the pull request and try again.",
            false,
        ));
    }
    Ok(())
}

pub(super) async fn verified_run(
    root: &Path,
    repo: &str,
    number: u64,
    run_id: u64,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    repository::number(number)?;
    if run_id == 0 {
        return Err(invalid());
    }
    let pr = pull_request(root, repo, number, "headRefOid", budget).await?;
    let run = api(
        root,
        "GET",
        &format!("repos/{repo}/actions/runs/{run_id}"),
        None,
        budget,
    )
    .await?;
    validate_run(&pr, &run, repo)?;
    Ok(run)
}

pub async fn check_log(
    root: &Path,
    request: &PullRequestCheckLogRequest,
    repo: &str,
    budget: &Budget,
) -> Result<Value, ServiceError> {
    repository::number(request.number)?;
    if request.run_id == 0 {
        return Err(invalid());
    }
    verified_run(root, repo, request.number, request.run_id, budget).await?;
    let (output, capture_truncated) = gh_excerpt(
        root,
        vec![
            "run".into(),
            "view".into(),
            request.run_id.to_string(),
            "--repo".into(),
            repo.to_owned(),
            "--log-failed".into(),
        ],
        budget,
    )
    .await?;
    let (text, truncated) = excerpt(&output);
    Ok(json!({"text":text,"truncated":truncated || capture_truncated}))
}

pub(super) fn excerpt(value: &str) -> (String, bool) {
    const LIMIT: usize = 32_000;
    let mut output = String::new();
    let mut escaped = false;
    for ch in value.chars() {
        if ch == '\u{1b}' {
            escaped = true;
            continue;
        }
        if escaped {
            if ch.is_ascii_alphabetic() {
                escaped = false;
            }
            continue;
        }
        if ch.is_control() && ch != '\n' && ch != '\t' {
            continue;
        }
        output.push(ch);
    }
    let tail_lines: Vec<_> = output.lines().rev().take(400).collect();
    let omitted_lines = output.lines().nth(400).is_some();
    if omitted_lines {
        let mut tail = tail_lines.into_iter().rev().collect::<Vec<_>>().join("\n");
        if output.ends_with('\n') {
            tail.push('\n');
        }
        output = tail;
    }
    let omitted_bytes = output.len() > LIMIT;
    if omitted_bytes {
        let mut start = output.len() - LIMIT;
        while !output.is_char_boundary(start) {
            start += 1;
        }
        output = output[start..].to_owned();
    }
    (output, omitted_lines || omitted_bytes)
}
