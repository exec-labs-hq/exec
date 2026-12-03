//! Desktop adapters for the portable authenticated cloud API.

pub(crate) mod gateway;
mod scoped;

#[cfg(test)]
mod scoped_gate_tests;
#[cfg(test)]
mod scoped_support;
#[cfg(test)]
mod scoped_tests;

use std::sync::Arc;

use serde::de::DeserializeOwned;
use tauri::{AppHandle, Manager};

pub use exec_domain::cloud_api::Request;

use exec_domain::cloud_api::CloudApiClient;

/// Registers the one shared cloud client every desktop cloud call reads from state (contracts 13.0).
/// An invalid or insecure `EXEC_API_BASE_URL` leaves it unregistered, so calls fail with
/// `cloud_unavailable` and no bearer token ever reaches an unvalidated host. Returns whether it is registered.
pub(crate) fn register_client<R: tauri::Runtime>(app: &impl Manager<R>) -> bool {
    let client = if crate::oss::is_oss_mode() {
        let data_root = app.path().app_data_dir().ok();
        CloudApiClient::from_environment_with_data_root(data_root.as_deref())
    } else {
        let base = std::env::var(exec_domain::cloud_api::oss_endpoint::ENV_API_BASE_URL)
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| {
                exec_domain::cloud_api::oss_endpoint::DEFAULT_LOOPBACK_API_URL.to_owned()
            });
        CloudApiClient::new(&base)
    };
    match client {
        Ok(client) => app.manage(Arc::new(client)),
        Err(_) => false,
    }
}

/// Fails with `account_changed` unless the AuthService
/// transition epoch still equals `expected_transition_epoch` after credential
/// resolution, immediately before dispatch, and after the response. Pass
/// `Grant.local_epoch`; the persisted `account_epoch` is a different value.
/// The fresh catalog GET and ordinary scoped callers use no-op gates (contracts 13.6).
pub(crate) async fn send_scoped<T: DeserializeOwned>(
    app: &AppHandle,
    expected_transition_epoch: u64,
    request: Request<'_>,
) -> Result<T, crate::reliability::ServiceError> {
    send_scoped_gated(
        app,
        expected_transition_epoch,
        || async { Ok(()) },
        || Ok(()),
        request,
    )
    .await
}

/// Scoped send with an async full-authority `gate` and a synchronous dispatch-time `local`
/// check (contracts 13.6), run in that order after the bearer and before the send.
pub(crate) async fn send_scoped_gated<T, G, GFut, L>(
    app: &AppHandle,
    expected_transition_epoch: u64,
    gate: G,
    local: L,
    request: Request<'_>,
) -> Result<T, crate::reliability::ServiceError>
where
    T: DeserializeOwned,
    G: FnOnce() -> GFut + Send,
    GFut: std::future::Future<Output = Result<(), crate::reliability::ServiceError>> + Send,
    L: FnOnce() -> Result<(), crate::reliability::ServiceError> + Send,
{
    crate::oss::refresh_session_if_rotated(app).await;
    let gateway = scoped::ScopedGateway::new(app.clone(), expected_transition_epoch, gate, local);
    exec_domain::cloud_api::send(&gateway, request).await
}

/// `send_scoped_gated` with the bounded response bytes left undecoded, for a reply that is not
/// always JSON (the image answer can be a binary container).
pub(crate) async fn send_scoped_gated_bytes<G, GFut, L>(
    app: &AppHandle,
    expected_transition_epoch: u64,
    gate: G,
    local: L,
    request: Request<'_>,
) -> Result<Vec<u8>, crate::reliability::ServiceError>
where
    G: FnOnce() -> GFut + Send,
    GFut: std::future::Future<Output = Result<(), crate::reliability::ServiceError>> + Send,
    L: FnOnce() -> Result<(), crate::reliability::ServiceError> + Send,
{
    crate::oss::refresh_session_if_rotated(app).await;
    let gateway = scoped::ScopedGateway::new(app.clone(), expected_transition_epoch, gate, local);
    exec_domain::cloud_api::CloudGateway::send_bytes(&gateway, request).await
}

/// Streaming scoped send for `POST v1/media/audio`, writing directly to disk without whole-file RAM buffers.
#[allow(clippy::result_large_err)]
pub(crate) async fn send_scoped_gated_stream<G, GFut, L, W, C>(
    app: &AppHandle,
    expected_transition_epoch: u64,
    gate: G,
    local: L,
    request: Request<'_>,
    on_chunk: W,
    check_chunk: C,
) -> Result<exec_domain::cloud_api::StreamOutcome, exec_domain::cloud_api::StreamFailure>
where
    G: FnOnce() -> GFut + Send,
    GFut: std::future::Future<Output = Result<(), crate::reliability::ServiceError>> + Send,
    L: FnOnce() -> Result<(), crate::reliability::ServiceError> + Send,
    W: FnMut(&[u8]) -> Result<(), crate::reliability::ServiceError> + Send,
    C: FnMut() -> Result<(), crate::reliability::ServiceError> + Send,
{
    crate::oss::refresh_session_if_rotated(app).await;
    scoped::send_fenced_stream(
        app,
        expected_transition_epoch,
        gate,
        local,
        request,
        on_chunk,
        check_chunk,
    )
    .await
}

pub(crate) async fn send_scoped_transcribe_part<G, GFut, L>(
    app: &AppHandle,
    expected_transition_epoch: u64,
    gate: G,
    local: L,
    request: exec_domain::cloud_api::TranscribePartRequest<'_>,
) -> Result<exec_domain::cloud_api::TranscribePartResponse, crate::reliability::ServiceError>
where
    G: FnOnce() -> GFut + Send,
    GFut: std::future::Future<Output = Result<(), crate::reliability::ServiceError>> + Send,
    L: FnOnce() -> Result<(), crate::reliability::ServiceError> + Send,
{
    crate::oss::refresh_session_if_rotated(app).await;
    scoped::send_fenced_transcribe_part(app, expected_transition_epoch, gate, local, request).await
}
