//! Per-canvas 1-in-flight write serialization and read-only fence for timeline and motion writes.
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use tokio::sync::OwnedSemaphorePermit;

use crate::studio::{
    authority::Grant, deadline::Deadline, host::errors as host_errors, state::Project,
};

pub(in crate::studio::mcp) fn require_writable_grant(
    mutating: bool,
    grant: &Grant,
    project: &Project,
) -> Result<(), ServiceError> {
    if mutating && (grant.read_only || project.grant.read_only) {
        return Err(ServiceError::new(
            "not_allowed",
            "This canvas is view only.",
            false,
        ));
    }
    Ok(())
}

pub(in crate::studio::mcp) async fn acquire_timeline_write_if_needed(
    tool: &str,
    project: &Project,
    deadline: Deadline,
) -> Result<Option<OwnedSemaphorePermit>, ServiceError> {
    if !matches!(tool, "canvas_timeline_edit" | "canvas_motion_write") {
        return Ok(None);
    }
    let permit = tokio::time::timeout(
        deadline.remaining(Duration::from_secs(15))?,
        project.timeline_write.clone().acquire_owned(),
    )
    .await
    .map_err(|_| host_errors::timeout())?
    .map_err(|_| host_errors::unavailable())?;
    Ok(Some(permit))
}
