//! One upload of the deltas recorded since the last: drain, chunk, send, and settle.
//!
//! The registry is only drained once someone is signed in, so nothing is lost
//! before sign-in. Drained samples are split into bounded chunks; each chunk is
//! settled independently so delivered chunks are never re-sent and failed chunks
//! are re-absorbed only within the same consent interval.

use std::future::Future;
use std::path::Path;
use std::sync::Arc;

use exec_runtime_metrics::{chunk_samples, Batch};
use tauri::{AppHandle, Manager};

use crate::auth::AuthService;
use crate::cloud_api::{send_scoped, Request};
use crate::reliability::ServiceError;

/// The API's answer to a batch it will never accept.
const TERMINAL_CODE: &str = "invalid_request";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Flush {
    /// Nothing was waiting, or collection was turned off.
    Idle,
    /// Delivered, or dropped for good.
    Settled,
    /// Nobody is signed in; deltas stay in memory until someone is.
    SignedOut,
    /// At least one chunk was not delivered; its deltas are back in the registry.
    Retry,
}

pub(super) async fn flush(app: &AppHandle, spool: &Path, install_id: &str) -> Flush {
    if !exec_runtime_metrics::is_enabled() {
        return Flush::Idle;
    }
    let Some(auth) = app.try_state::<Arc<AuthService>>() else {
        return Flush::SignedOut;
    };
    let epoch = auth.transition_epoch();
    let signed_in = auth.verified_user_id().is_some();
    flush_with(spool, install_id, signed_in, |payload| async move {
        let request = Request::post(&["v1", "telemetry", "metrics"], payload)?;
        send_scoped::<serde_json::Value>(app, epoch, request)
            .await
            .map(drop)
    })
    .await
}

pub(super) async fn flush_with<F, Fut>(
    spool: &Path,
    install_id: &str,
    signed_in: bool,
    mut send: F,
) -> Flush
where
    F: FnMut(serde_json::Value) -> Fut,
    Fut: Future<Output = Result<(), ServiceError>>,
{
    let Some(consent_epoch) = exec_runtime_metrics::consent_epoch() else {
        return Flush::Idle;
    };
    for batch in exec_runtime_metrics::drain_spool(spool) {
        exec_runtime_metrics::absorb_for_epoch(&batch, consent_epoch);
    }
    if !signed_in {
        return Flush::SignedOut;
    }
    let Some(batch) = exec_runtime_metrics::drain_for_epoch(consent_epoch) else {
        return Flush::Idle;
    };
    let chunks = chunk_samples(&batch.samples);
    if chunks.is_empty() {
        return Flush::Idle;
    }
    let mut any_retry = false;
    for chunk in &chunks {
        if !exec_runtime_metrics::is_current_epoch(consent_epoch) {
            return Flush::Idle;
        }
        let payload = body(install_id, env!("CARGO_PKG_VERSION"), chunk);
        let result = send(payload).await;
        match settle(result, chunk, consent_epoch) {
            Flush::Retry => any_retry = true,
            Flush::Idle => return Flush::Idle,
            _ => {}
        }
    }
    if any_retry {
        Flush::Retry
    } else {
        Flush::Settled
    }
}

/// Decides what a send result means for the chunk that produced it.
fn settle(result: Result<(), ServiceError>, chunk: &Batch, consent_epoch: u64) -> Flush {
    if !exec_runtime_metrics::is_current_epoch(consent_epoch) {
        tracing::debug!(target: "metrics", "metric batch discarded after consent changed");
        return Flush::Idle;
    }
    match result {
        Ok(()) => Flush::Settled,
        Err(error) if error.code == TERMINAL_CODE => {
            tracing::warn!(target: "metrics", "metric batch refused as invalid and dropped");
            Flush::Settled
        }
        Err(error) => {
            if !exec_runtime_metrics::absorb_for_epoch(chunk, consent_epoch) {
                return Flush::Idle;
            }
            tracing::debug!(target: "metrics", code = %error.code, "metric upload deferred");
            Flush::Retry
        }
    }
}

fn body(install_id: &str, app_version: &str, batch: &Batch) -> serde_json::Value {
    let mut body = serde_json::to_value(batch).unwrap_or_default();
    body["install_id"] = install_id.into();
    body["app_version"] = app_version.into();
    body["os"] = operating_system().into();
    body
}

/// The API stores a closed set of operating systems.
fn operating_system() -> &'static str {
    match std::env::consts::OS {
        os @ ("macos" | "windows" | "linux") => os,
        _ => "other",
    }
}

#[cfg(test)]
#[path = "upload_tests.rs"]
mod tests;
