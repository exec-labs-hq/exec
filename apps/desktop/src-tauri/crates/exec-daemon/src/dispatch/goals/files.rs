//! Server-side Goal Run artifact reads.

use exec_domain::exec::goal::artifacts::{read_journal_page, read_run_report, JournalCursor};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{invalid_request, owned_run_artifacts};
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "run_read_journal" => journal(services, context, decode(payload)?),
        "run_read_report" => report(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn journal(
    services: &Services,
    context: &RequestContext,
    args: JournalArgs,
) -> Result<serde_json::Value, ServiceError> {
    let cursor = args
        .cursor
        .as_deref()
        .map(JournalCursor::decode)
        .transpose()
        .map_err(|_| invalid_request("That journal cursor is invalid."))?;
    let artifacts = owned_run_artifacts(services, context, &args.run_id)?;
    let page = read_journal_page(&artifacts.worktree, &artifacts.run, cursor.as_ref())
        .map_err(artifact_error)?;
    to_json(&page)
}

fn report(
    services: &Services,
    context: &RequestContext,
    args: ReportArgs,
) -> Result<serde_json::Value, ServiceError> {
    let artifacts = owned_run_artifacts(services, context, &args.run_id)?;
    let report = read_run_report(&artifacts.worktree, &artifacts.run).map_err(artifact_error)?;
    to_json(&report)
}

fn artifact_error(_error: std::io::Error) -> ServiceError {
    ServiceError::new(
        "run_artifact_unavailable",
        "That Run artifact is unavailable.",
        false,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct JournalArgs {
    run_id: String,
    cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReportArgs {
    run_id: String,
}

#[cfg(test)]
mod tests {
    use super::{JournalArgs, ReportArgs};

    #[test]
    fn artifact_requests_never_accept_a_renderer_path() {
        assert!(serde_json::from_value::<JournalArgs>(serde_json::json!({
            "run_id": "run-1", "cursor": null
        }))
        .is_ok());
        assert!(serde_json::from_value::<JournalArgs>(serde_json::json!({
            "run_id": "run-1", "path": "/tmp/not-accepted"
        }))
        .is_err());
        assert!(serde_json::from_value::<ReportArgs>(serde_json::json!({
            "run_id": "run-1", "worktree_path": "/tmp/not-accepted"
        }))
        .is_err());
    }
}
