//! Blocking artifact work retains the admission permit supplied by its caller.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;

use crate::auth::AuthService;

pub(super) async fn run<T: Send + 'static>(
    auth: Arc<AuthService>,
    epoch: u64,
    job: impl FnOnce() -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    let worker_auth = auth.clone();
    let result = tokio::task::spawn_blocking(move || {
        crate::auth::require_workspace_epoch(&worker_auth, epoch)?;
        job()
    })
    .await
    .map_err(|_| super::unavailable());
    crate::auth::require_workspace_epoch(&auth, epoch)?;
    result?
}

#[cfg(test)]
mod tests;
