use super::super::client::Client;
use super::super::identity::ProviderRepository;
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn invalid() -> ServiceError {
    ServiceError::new(
        "invalid_input",
        "Check the merge request details and try again.",
        false,
    )
}
pub(super) fn malformed() -> ServiceError {
    ServiceError::new(
        "provider_invalid_response",
        "GitLab returned an incomplete response. Refresh and try again.",
        true,
    )
}
pub(super) fn unsupported(message: &str) -> ServiceError {
    ServiceError::new("provider_unsupported_action", message, false)
}
pub(super) fn number(number: u64) -> Result<(), ServiceError> {
    if number == 0 || number > i32::MAX as u64 {
        Err(invalid())
    } else {
        Ok(())
    }
}
pub(super) fn text(value: &str, max: usize, required: bool) -> Result<(), ServiceError> {
    if value.len() > max || value.contains('\0') || (required && value.trim().is_empty()) {
        Err(invalid())
    } else {
        Ok(())
    }
}
pub(super) fn oid(value: &str) -> Result<(), ServiceError> {
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Err(invalid())
    } else {
        Ok(())
    }
}
pub(super) fn segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}
pub(super) fn cursor(value: &str) -> Result<u64, ServiceError> {
    let page = value.parse::<u64>().map_err(|_| invalid())?;
    if page == 0 || page > 10_000 || page.to_string() != value {
        Err(invalid())
    } else {
        Ok(page)
    }
}
pub(super) fn list(suffix: &str, page: u64) -> String {
    format!("{suffix}?per_page=100&page={page}")
}
pub(super) fn page_info(length: usize, page: u64) -> Value {
    json!({"hasNextPage":length==100,"endCursor":if length==100{Some((page+1).to_string())}else{None}})
}
pub(super) fn array(value: &Value) -> Result<&Vec<Value>, ServiceError> {
    value.as_array().ok_or_else(malformed)
}
pub(super) async fn mr(client: &Client, number_: u64) -> Result<Value, ServiceError> {
    number(number_)?;
    let value = client
        .request("GET", &format!("merge_requests/{number_}"), None)
        .await?;
    if value["iid"].as_u64() != Some(number_) {
        return Err(malformed());
    }
    Ok(value)
}
pub(super) async fn trusted_mr(
    client: &Client,
    repo: &ProviderRepository,
    number: u64,
) -> Result<Value, ServiceError> {
    let value = mr(client, number).await?;
    super::trust::mr(&value, repo, number)?;
    Ok(value)
}

pub(super) fn publish_required() -> ServiceError {
    ServiceError::new(
        "provider_publish_required",
        "Publish this branch and its latest commits before creating a merge request.",
        false,
    )
}
pub(super) fn require_head(mr: &Value, expected: &str) -> Result<(), ServiceError> {
    oid(expected)?;
    if mr["sha"].as_str() != Some(expected) {
        Err(ServiceError::new(
            "provider_head_changed",
            "This merge request has new commits. Refresh before continuing.",
            true,
        ))
    } else {
        Ok(())
    }
}
pub(super) fn discussion_id(value: &str) -> Result<(), ServiceError> {
    if value.is_empty()
        || value.len() > 256
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    {
        Err(invalid())
    } else {
        Ok(())
    }
}

pub(super) fn open(mr: &Value) -> Result<(), ServiceError> {
    if mr["state"] != "opened" {
        Err(ServiceError::new(
            "provider_action_blocked",
            "This merge request is no longer open. Refresh before continuing.",
            false,
        ))
    } else {
        Ok(())
    }
}
pub(super) fn merge_ready(mr: &Value) -> Result<(), ServiceError> {
    open(mr)?;
    if mr["draft"] == true || mr["work_in_progress"] == true || mr["has_conflicts"] == true {
        Err(ServiceError::new(
            "provider_action_blocked",
            "Mark this merge request ready and resolve its conflicts before merging.",
            false,
        ))
    } else {
        Ok(())
    }
}
