//! Session admission shared by native Canvas and Artifact workspace operations.
use exec_domain::reliability::ServiceError;

use super::*;

/// Keep an admitted action bound to its original account, workspace, and role.
pub(crate) fn require_workspace_epoch(
    service: &AuthService,
    epoch: u64,
) -> Result<(), ServiceError> {
    service
        .require_auth_work(epoch, false)
        .map_err(admission_error)
}

pub(crate) async fn require_workspace_session(
    app: &AppHandle,
    service: &AuthService,
    refresh_wait: Duration,
) -> Result<(), ServiceError> {
    let result = require_with(service, refresh_wait, |event| {
        tracing::info!(target: "workspace-auth", "session_refresh_required");
        app.emit(event, serde_json::json!({}))
            .map_err(|_| "auth_unavailable".to_owned())
    })
    .await;
    if let Err(error) = &result {
        tracing::warn!(target: "workspace-auth", code = %error.code, "workspace session admission failed");
    }
    result
}

async fn require_with<F>(
    service: &AuthService,
    refresh_wait: Duration,
    request_refresh: F,
) -> Result<(), ServiceError>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let epoch = service.transition_epoch();
    // Include auth-lock contention in the caller's budget, not only the refresh response wait.
    let session = tokio::time::timeout(
        refresh_wait,
        super::refresh::ensure_or_request_refresh_with(service, 0, refresh_wait, request_refresh),
    )
    .await
    .map_err(|_| refreshing())?
    .map_err(admission_error)?;
    // A refreshed token may continue this action; a different account or workspace may not.
    require_workspace_epoch(service, epoch)?;
    session.ok_or_else(refreshing)?;
    Ok(())
}

fn refreshing() -> ServiceError {
    ServiceError::new(
        "session_refreshing",
        "Reconnecting your account. Try again.",
        true,
    )
}

fn admission_error(reason: String) -> ServiceError {
    match reason.as_str() {
        "signed_out" => ServiceError::new("signed_out", "Sign in to continue.", false),
        "auth_logout_pending" => ServiceError::new(
            "auth_logout_pending",
            "Finish signing out to continue.",
            false,
        ),
        "auth_stale" => ServiceError::new("auth_stale", "Your account changed. Try again.", true),
        _ => ServiceError::new(
            "auth_unavailable",
            "Your account is unavailable. Try again.",
            true,
        ),
    }
}

#[cfg(test)]
#[path = "workspace_session_tests.rs"]
mod tests;
