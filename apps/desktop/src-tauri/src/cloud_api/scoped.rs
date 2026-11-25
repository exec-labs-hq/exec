//! Cloud sends bound to the AuthService transition epoch captured at admission.
//!
//! A paid generation is admitted for one local account epoch. Credentials are
//! resolved fresh for the request, so the epoch is compared after that
//! resolution, immediately before dispatch, and after the response bytes. A
//! mismatch is `account_changed` without credential or provider detail. After
//! dispatch it means the purchase outcome is unknown: callers never retry and
//! never invent a cost.

use std::future::Future;
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use exec_domain::cloud_api::{
    send_authorized_checked, send_authorized_stream, send_authorized_transcribe_part,
    CloudApiClient, CloudGateway, Request, StreamFailure, StreamOutcome, TranscribePartRequest,
    TranscribePartResponse,
};
use tauri::{AppHandle, Manager};

use super::gateway::{cloud_unavailable, resolve_bearer};
use crate::reliability::ServiceError;

pub(super) fn account_changed() -> ServiceError {
    ServiceError::new("account_changed", "Your account changed. Try again.", false)
}

/// Testable core: the bearer future and the epoch getter are injected. `gate` (async, full job
/// authority) and `local` (sync, at dispatch) are the contracts 13.6 ports. Order: bearer
/// resolution, epoch check, `gate`, epoch check, then the existing `send_authorized_checked`
/// whose hook checks the epoch and then `local` immediately before the send, then the epoch
/// check after the response bytes. Ordinary callers pass no-op callbacks (unchanged behavior).
pub(super) async fn send_fenced<R, Fut, G, GFut, L>(
    resolve_bearer: R,
    gate: G,
    local: L,
    transition_epoch: impl Fn() -> u64,
    expected: u64,
    client: &CloudApiClient,
    request: Request<'_>,
) -> Result<Vec<u8>, ServiceError>
where
    R: FnOnce() -> Fut,
    Fut: Future<Output = Result<String, ServiceError>>,
    G: FnOnce() -> GFut,
    GFut: Future<Output = Result<(), ServiceError>>,
    L: FnOnce() -> Result<(), ServiceError>,
{
    let bearer = resolve_bearer().await?;
    if transition_epoch() != expected {
        return Err(account_changed());
    }
    gate().await?;
    if transition_epoch() != expected {
        return Err(account_changed());
    }
    let body = send_authorized_checked(client, &bearer, request, || {
        if transition_epoch() != expected {
            Err(account_changed())
        } else {
            local()
        }
    })
    .await?;
    if transition_epoch() != expected {
        return Err(account_changed());
    }
    Ok(body)
}

#[allow(clippy::result_large_err)]
pub(super) async fn send_fenced_stream<G, GFut, L, W, C>(
    app: &AppHandle,
    expected: u64,
    gate: G,
    local: L,
    request: Request<'_>,
    on_chunk: W,
    mut check_chunk: C,
) -> Result<StreamOutcome, StreamFailure>
where
    G: FnOnce() -> GFut + Send,
    GFut: Future<Output = Result<(), ServiceError>> + Send,
    L: FnOnce() -> Result<(), ServiceError> + Send,
    W: FnMut(&[u8]) -> Result<(), ServiceError> + Send,
    C: FnMut() -> Result<(), ServiceError> + Send,
{
    let client = app
        .try_state::<Arc<CloudApiClient>>()
        .ok_or_else(|| StreamFailure {
            error: cloud_unavailable(),
            generation_id: None,
        })?
        .inner()
        .clone();
    let auth = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(|| StreamFailure {
            error: cloud_unavailable(),
            generation_id: None,
        })?
        .inner()
        .clone();
    let bearer = resolve_bearer(app).await.map_err(|error| StreamFailure {
        error,
        generation_id: None,
    })?;
    if auth.transition_epoch() != expected {
        return Err(StreamFailure {
            error: account_changed(),
            generation_id: None,
        });
    }
    gate().await.map_err(|error| StreamFailure {
        error,
        generation_id: None,
    })?;
    if auth.transition_epoch() != expected {
        return Err(StreamFailure {
            error: account_changed(),
            generation_id: None,
        });
    }
    let outcome = send_authorized_stream(
        &client,
        &bearer,
        request,
        || {
            if auth.transition_epoch() != expected {
                Err(account_changed())
            } else {
                local()
            }
        },
        on_chunk,
        || {
            if auth.transition_epoch() != expected {
                Err(account_changed())
            } else {
                check_chunk()
            }
        },
    )
    .await?;
    if auth.transition_epoch() != expected {
        return Err(StreamFailure {
            error: account_changed(),
            generation_id: outcome.generation_id,
        });
    }
    Ok(outcome)
}

pub(super) async fn send_fenced_transcribe_part<G, GFut, L>(
    app: &AppHandle,
    expected: u64,
    gate: G,
    local: L,
    request: TranscribePartRequest<'_>,
) -> Result<TranscribePartResponse, ServiceError>
where
    G: FnOnce() -> GFut + Send,
    GFut: Future<Output = Result<(), ServiceError>> + Send,
    L: FnOnce() -> Result<(), ServiceError> + Send,
{
    let client = app
        .try_state::<Arc<CloudApiClient>>()
        .ok_or_else(cloud_unavailable)?
        .inner()
        .clone();
    let auth = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(cloud_unavailable)?
        .inner()
        .clone();
    let bearer = resolve_bearer(app).await?;
    if auth.transition_epoch() != expected {
        return Err(account_changed());
    }
    gate().await?;
    if auth.transition_epoch() != expected {
        return Err(account_changed());
    }
    let resp = send_authorized_transcribe_part(&client, &bearer, request, || {
        if auth.transition_epoch() != expected {
            Err(account_changed())
        } else {
            local()
        }
    })
    .await?;
    if auth.transition_epoch() != expected {
        return Err(account_changed());
    }
    Ok(resp)
}

/// The scoped capability, reusing the portable decoder through `CloudGateway`. It retains the
/// gate and local callbacks in `Mutex<Option<..>>`, takes each once and refuses a second send.
pub(super) struct ScopedGateway<G, GFut, L> {
    app: AppHandle,
    expected: u64,
    gate: Mutex<Option<G>>,
    local: Mutex<Option<L>>,
    _gate_future: PhantomData<fn() -> GFut>,
}

impl<G, GFut, L> ScopedGateway<G, GFut, L> {
    pub(super) fn new(app: AppHandle, expected: u64, gate: G, local: L) -> Self {
        Self {
            app,
            expected,
            gate: Mutex::new(Some(gate)),
            local: Mutex::new(Some(local)),
            _gate_future: PhantomData,
        }
    }
}

impl<G, GFut, L> CloudGateway for ScopedGateway<G, GFut, L>
where
    G: FnOnce() -> GFut + Send,
    GFut: Future<Output = Result<(), ServiceError>> + Send,
    L: FnOnce() -> Result<(), ServiceError> + Send,
{
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async move {
            let client = self
                .app
                .try_state::<Arc<CloudApiClient>>()
                .ok_or_else(cloud_unavailable)?
                .inner()
                .clone();
            let auth = self
                .app
                .try_state::<Arc<crate::auth::AuthService>>()
                .ok_or_else(cloud_unavailable)?
                .inner()
                .clone();
            let gate = self
                .gate
                .lock()
                .ok()
                .and_then(|mut slot| slot.take())
                .ok_or_else(cloud_unavailable)?;
            let local = self
                .local
                .lock()
                .ok()
                .and_then(|mut slot| slot.take())
                .ok_or_else(cloud_unavailable)?;
            send_fenced(
                || resolve_bearer(&self.app),
                gate,
                local,
                || auth.transition_epoch(),
                self.expected,
                &client,
                request,
            )
            .await
        })
    }
}
