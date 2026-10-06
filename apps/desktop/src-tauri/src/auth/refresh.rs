use super::*;

const CLERK_SESSION_REFRESH_WAIT: Duration = Duration::from_secs(20);

pub(super) async fn ensure_or_request_refresh_with<F>(
    service: &AuthService,
    min_seconds: i64,
    refresh_wait: Duration,
    request_refresh: F,
) -> Result<Option<NativeSession>, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    // Subscribe before the first check so a refresh racing with admission is
    // either observed by `ensure` or retained as an unread watch change.
    let mut session_changes = service.session_changed.subscribe();
    match service.ensure(min_seconds).await {
        Ok(session) => Ok(Some(session)),
        Err(error) if error == "session_expiring" => {
            request_refresh(crate::ipc::EV_AUTH_REFRESH_REQUIRED)?;
            match tokio::time::timeout(refresh_wait, async {
                loop {
                    session_changes
                        .changed()
                        .await
                        .map_err(|_| "auth_unavailable".to_string())?;
                    match service.ensure(min_seconds).await {
                        Ok(session) => return Ok(Some(session)),
                        Err(error) if error == "session_expiring" => continue,
                        Err(error) => return Err(error),
                    }
                }
            })
            .await
            {
                Ok(result) => result,
                Err(_) => Ok(None),
            }
        }
        Err(error) => Err(error),
    }
}

/// Return a sufficiently fresh native session, or ask Clerk's webview bridge
/// to refresh an expiring token before the caller retries.
pub async fn ensure_or_request_refresh(
    app: &AppHandle,
    service: &AuthService,
    min_seconds: i64,
) -> Result<Option<NativeSession>, String> {
    ensure_or_request_refresh_with(service, min_seconds, CLERK_SESSION_REFRESH_WAIT, |event| {
        app.emit(event, serde_json::json!({}))
            .map_err(|error| format!("auth_refresh_request_failed: {error}"))
    })
    .await
}
