use std::path::Path;

use super::process::{invalid, Budget};
use crate::operation::process::ProcessFailureKind;
use crate::reliability::ServiceError;

pub(super) fn parse_remote(remote: &str) -> Result<String, ServiceError> {
    let remote = remote.trim();
    let path = if let Some(path) = remote.strip_prefix("git@github.com:") {
        path.to_owned()
    } else {
        let url = url::Url::parse(remote).map_err(|_| unsupported())?;
        if url.host_str() != Some("github.com")
            || !matches!(url.scheme(), "https" | "ssh")
            || url.port().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(unsupported());
        }
        url.path().trim_start_matches('/').to_owned()
    };
    let path = path.strip_suffix(".git").unwrap_or(&path);
    let components: Vec<_> = path.split('/').collect();
    // GitHub owners cannot start with a dot, but repositories can (`.github`).
    if components.len() != 2
        || components[0].starts_with('.')
        || components.iter().any(|part| {
            part.is_empty()
                || part.len() > 100
                || matches!(*part, "." | "..")
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err(invalid());
    }
    Ok(path.to_owned())
}

fn unsupported() -> ServiceError {
    ServiceError::new(
        "github_remote_required",
        "Pull requests need an origin remote hosted on GitHub.com.",
        false,
    )
}

pub(super) async fn origin_repository(
    root: &Path,
    budget: &Budget,
) -> Result<String, ServiceError> {
    remote(root, "origin", budget)
        .await?
        .ok_or_else(unsupported)
}

pub(super) async fn remote(
    root: &Path,
    name: &str,
    budget: &Budget,
) -> Result<Option<String>, ServiceError> {
    let output = super::super::git_spec(
        root,
        vec!["remote".into(), "get-url".into(), name.into()],
        None,
        budget.policy()?,
        4096,
    )
    .await;
    let output = match output {
        Ok(output) => output,
        Err(failure)
            if failure.kind == ProcessFailureKind::Exit
                && failure
                    .output
                    .as_ref()
                    .is_some_and(|o| o.exit_code == Some(2)) =>
        {
            return Ok(None)
        }
        Err(failure) => return Err(*failure.error),
    };
    if output.stdout_truncated {
        return Err(unsupported());
    }
    parse_remote(&output.stdout).map(Some)
}

pub(super) fn number(value: u64) -> Result<u64, ServiceError> {
    if value == 0 || value > i32::MAX as u64 {
        Err(invalid())
    } else {
        Ok(value)
    }
}
pub(super) fn text(value: &str, max: usize, required: bool) -> Result<(), ServiceError> {
    if value.len() > max || value.contains('\0') || (required && value.trim().is_empty()) {
        Err(invalid())
    } else {
        Ok(())
    }
}
pub(super) fn node_id(value: &str) -> Result<(), ServiceError> {
    if value.is_empty()
        || value.len() > 256
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_=-".contains(&b))
    {
        Err(invalid())
    } else {
        Ok(())
    }
}
pub(super) fn oid(value: &str) -> Result<(), ServiceError> {
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        Err(invalid())
    } else {
        Ok(())
    }
}

pub(super) fn comment_belongs_to_pr(
    comment: &serde_json::Value,
    repository: &str,
    number: u64,
) -> bool {
    comment["pull_request_url"].as_str().is_some_and(|url| {
        url.eq_ignore_ascii_case(&format!(
            "https://api.github.com/repos/{repository}/pulls/{number}"
        ))
    })
}
