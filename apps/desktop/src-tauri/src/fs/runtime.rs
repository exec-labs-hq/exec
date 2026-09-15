use crate::auth::AuthService;
use crate::reliability::ServiceError;

const FINITE_FS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

pub(crate) fn current_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to access repository files.",
            false,
        )
    })
}

/// Runs filesystem work off the UI thread under one shared finite budget.
///
/// Visible to the crate so the document module reuses this timeout policy
/// rather than growing a second one that could drift from it.
pub(crate) async fn run_finite_fs<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(FINITE_FS_TIMEOUT, task)
        .await
        .map_err(|_| {
            ServiceError::new(
                "timed_out",
                "The filesystem did not respond in time. Check that the drive is connected and try again.",
                true,
            )
        })?
        .map_err(|_| ServiceError::internal())?
}
