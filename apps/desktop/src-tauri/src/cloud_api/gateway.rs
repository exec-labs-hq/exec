//! Desktop implementation of the portable authenticated cloud capability.

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::reliability::{ServiceError, SuggestedActionKind};

const MIN_TOKEN_LIFETIME_SECONDS: i64 = 30;

/// Obtain the current session's bearer token for one request.
///
/// This retains the existing organization-switch and token-refresh semantics;
/// the scoped sender fences the resolved credential before dispatch.
pub(crate) async fn resolve_bearer(app: &AppHandle) -> Result<String, ServiceError> {
    let auth = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(cloud_unavailable)?
        .inner()
        .clone();
    let session = crate::auth::ensure_or_request_refresh(app, &auth, MIN_TOKEN_LIFETIME_SECONDS)
        .await
        .map_err(|error| match error.as_str() {
            "signed_out" => ServiceError::new("signed_out", "Sign in to continue.", false),
            "auth_logout_pending" => ServiceError::new(
                "auth_logout_pending",
                "Finish signing out to continue.",
                false,
            ),
            _ => cloud_unavailable(),
        })?
        .ok_or_else(|| {
            ServiceError::new(
                "session_refreshing",
                "Reconnecting your account. Try again.",
                true,
            )
            .with_action(SuggestedActionKind::Retry, "Try again")
        })?;
    Ok(session.token)
}

pub(super) fn cloud_unavailable() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
    .with_action(SuggestedActionKind::Retry, "Try again")
}
