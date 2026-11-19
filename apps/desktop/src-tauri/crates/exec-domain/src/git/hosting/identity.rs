use super::process::{api, invalid, Budget};
use super::repository::{origin_repository, parse_remote, remote};
use crate::reliability::ServiceError;
use serde_json::Value;
use std::path::Path;

pub(super) struct RepositoryIdentity {
    pub base: String,
    pub head: String,
    pub default_branch: String,
}

pub(super) fn select_base(
    origin: &str,
    upstream: Option<&str>,
    metadata: Option<&Value>,
) -> Result<String, ServiceError> {
    if let Some(upstream) = upstream {
        return Ok(upstream.to_owned());
    }
    let Some(metadata) = metadata else {
        return Ok(origin.to_owned());
    };
    if metadata["fork"].as_bool() != Some(true) {
        return Ok(origin.to_owned());
    }
    let parent = metadata
        .pointer("/parent/full_name")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    parse_remote(&format!("https://github.com/{parent}"))
}

pub(super) async fn resolve(
    root: &Path,
    budget: &Budget,
) -> Result<RepositoryIdentity, ServiceError> {
    let head = origin_repository(root, budget).await?;
    let upstream = optional_upstream(remote(root, "upstream", budget).await)?;
    let metadata = if upstream.is_none() {
        Some(api(root, "GET", &format!("repos/{head}"), None, budget).await?)
    } else {
        None
    };
    let base = select_base(&head, upstream.as_deref(), metadata.as_ref())?;
    let base_metadata = if let Some(metadata) = metadata {
        if base.eq_ignore_ascii_case(&head) {
            metadata
        } else {
            metadata["parent"].clone()
        }
    } else {
        api(root, "GET", &format!("repos/{base}"), None, budget).await?
    };
    let default_branch = default_branch(&base_metadata)?;
    Ok(RepositoryIdentity {
        base,
        head,
        default_branch,
    })
}

pub(super) fn default_branch(metadata: &Value) -> Result<String, ServiceError> {
    metadata["default_branch"]
        .as_str()
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .ok_or_else(invalid)
}

pub(super) fn optional_upstream(
    result: Result<Option<String>, ServiceError>,
) -> Result<Option<String>, ServiceError> {
    match result {
        Err(error)
            if matches!(
                error.code.as_str(),
                "github_remote_required" | "invalid_input"
            ) =>
        {
            Ok(None)
        }
        result => result,
    }
}
