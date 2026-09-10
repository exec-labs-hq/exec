//! Typed Loop calls against the organization's read model.
//!
//! Every write here is a projection of something this Mac already decided. The
//! service cannot start, stop, or reschedule anything, and nothing on this side
//! waits for it: if these calls never succeed, the Loops still run and the outbox
//! keeps the work. That is why they are all complete-state PUTs addressed by a
//! client-reserved id, and why a repeat is not a second event.
//!
//! The read commands exist for the team view, where a person looks at a Loop that
//! belongs to somebody else's Mac and this service is the only thing that can
//! answer.

use tauri::AppHandle;

use super::{send, Request};
use crate::reliability::ServiceError;

const MAX_IDENTIFIER_BYTES: usize = 128;

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That Loop action could not be completed.",
        false,
    )
}

fn organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..].chars().all(|c| c.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

/// Validate an id before it becomes a path segment, so a malformed one never
/// costs a round trip and can never escape the host.
fn identifier(value: &str) -> Result<&str, ServiceError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    valid.then_some(value).ok_or_else(invalid_request)
}

/// Publish a Loop definition.
pub(crate) async fn publish_loop(
    app: &AppHandle,
    organization_id: &str,
    loop_id: &str,
    payload: serde_json::Value,
) -> Result<(), ServiceError> {
    let org = self::organization_id(organization_id)?;
    let id = identifier(loop_id)?;
    let _: serde_json::Value = send(
        app,
        Request::put(&["v1", "organizations", org, "loops", id], payload)?,
    )
    .await?;
    Ok(())
}

/// Publish a Run summary.
pub(crate) async fn publish_run(
    app: &AppHandle,
    organization_id: &str,
    loop_id: &str,
    run_id: &str,
    payload: serde_json::Value,
) -> Result<(), ServiceError> {
    let org = self::organization_id(organization_id)?;
    let loop_id = identifier(loop_id)?;
    let run_id = identifier(run_id)?;
    let _: serde_json::Value = send(
        app,
        Request::put(
            &["v1", "organizations", org, "loops", loop_id, "runs", run_id],
            payload,
        )?,
    )
    .await?;
    Ok(())
}

/// The organization's Loops, for the team view.
#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_loop_list(
    app: AppHandle,
    organization_id: String,
    project_id: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let query = [
        ("project", project_id.unwrap_or_default()),
        ("cursor", cursor.unwrap_or_default()),
        ("limit", limit.map(|n| n.to_string()).unwrap_or_default()),
    ];
    send(
        &app,
        Request::get(&["v1", "organizations", org, "loops"]).with_query(&query),
    )
    .await
}

/// One organization Loop with its latest Run.
#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_loop_get(
    app: AppHandle,
    organization_id: String,
    loop_id: String,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = identifier(&loop_id)?;
    send(
        &app,
        Request::get(&["v1", "organizations", org, "loops", id]),
    )
    .await
}

/// One organization Loop's Run history.
#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_loop_runs(
    app: AppHandle,
    organization_id: String,
    loop_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<serde_json::Value, ServiceError> {
    let org = self::organization_id(&organization_id)?;
    let id = identifier(&loop_id)?;
    let query = [
        ("cursor", cursor.unwrap_or_default()),
        ("limit", limit.map(|n| n.to_string()).unwrap_or_default()),
    ];
    send(
        &app,
        Request::get(&["v1", "organizations", org, "loops", id, "runs"]).with_query(&query),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_identifier_that_could_escape_the_path_is_refused() {
        for hostile in [
            "../../admin",
            "loop/../other",
            "loop%2f..",
            "",
            "loop id",
            "loop?query=1",
        ] {
            assert!(identifier(hostile).is_err(), "{hostile} must be refused");
        }
        assert!(identifier("run_9f8c-42").is_ok());
    }
}
