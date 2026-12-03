//! Loopback Go API (`PUT /v1/oss/providers`) and `execd` (`OssMemoryUpdate`) provider sync.
//!
//! One push runs at a time (`OssState::sync_gate`) and always sends the latest committed keys, read
//! under that gate. Concurrent saves therefore cannot land out of order: whichever push runs last
//! carries the newest record, and a push that a newer save overtakes stops retrying.

use std::sync::{Arc, LazyLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::sync_retry::{push_with_retry, Outcome, SyncError, LADDER};
use super::telemetry::{record_sync_failure, SyncTarget};
use super::{OssState, ResolvedOssKeys};
use crate::daemon_supervisor::DaemonSupervisor;

const DEFAULT_API_BASE_URL: &str = "http://127.0.0.1:8080";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(250);
const REQUEST_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Serialize)]
struct GoProvidersPayload<'a> {
    gemini_api_key: &'a str,
    openrouter_api_key: &'a str,
}

pub(crate) fn resolve_loopback_providers_url(
    raw_base_url: Option<&str>,
) -> Result<reqwest::Url, &'static str> {
    let base = raw_base_url
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_API_BASE_URL);
    let mut url =
        reqwest::Url::parse(base.trim_end_matches('/')).map_err(|_| "invalid_api_base_url")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("invalid_api_base_url");
    }
    if !matches!(url.scheme(), "http" | "https") {
        return Err("unsupported_api_scheme");
    }
    if !matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
    ) {
        return Err("non_loopback_api_host");
    }
    url.path_segments_mut()
        .map_err(|_| "invalid_api_base_url")?
        .extend(["v1", "oss", "providers"]);
    Ok(url)
}

fn loopback_http_client() -> Option<&'static reqwest::Client> {
    static CLIENT: LazyLock<Option<reqwest::Client>> = LazyLock::new(|| {
        reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .ok()
    });
    CLIENT.as_ref()
}

/// One authenticated `PUT /v1/oss/providers`. The bearer is the per-user local credential.
pub(crate) async fn put_providers(
    client: &reqwest::Client,
    url: &reqwest::Url,
    token: &str,
    keys: &ResolvedOssKeys,
) -> Result<(), SyncError> {
    let payload = GoProvidersPayload {
        gemini_api_key: keys.gemini.as_deref().unwrap_or(""),
        openrouter_api_key: keys.openrouter.as_deref().unwrap_or(""),
    };
    match client
        .put(url.clone())
        .bearer_auth(token)
        .json(&payload)
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => Ok(()),
        Ok(response) => Err(SyncError::Rejected(response.status().as_u16())),
        Err(_) => Err(SyncError::Unreachable),
    }
}

fn resolve_attempt_providers_url(
    oss: &OssState,
    explicit_base_url: Option<&str>,
) -> Result<reqwest::Url, SyncError> {
    if let Some(explicit) = explicit_base_url.map(str::trim).filter(|v| !v.is_empty()) {
        return resolve_loopback_providers_url(Some(explicit)).map_err(|_| SyncError::InvalidUrl);
    }
    let dynamic = oss.dynamic_endpoint_url();
    if dynamic.is_none() {
        use exec_domain::cloud_api::oss_endpoint::{
            managed_endpoint_required, resolve_endpoint_file_path,
        };
        let endpoint = resolve_endpoint_file_path(Some(&oss.data_root));
        if managed_endpoint_required(endpoint.as_deref()) {
            return Err(SyncError::Unreachable);
        }
    }
    resolve_loopback_providers_url(dynamic.as_deref()).map_err(|_| SyncError::InvalidUrl)
}

async fn put_once(
    oss: &Arc<OssState>,
    explicit_base_url: Option<&str>,
    keys: &ResolvedOssKeys,
) -> Result<(), SyncError> {
    let url = resolve_attempt_providers_url(oss, explicit_base_url)?;
    let client = loopback_http_client().ok_or(SyncError::ClientUnavailable)?;
    let reader = oss.clone();
    let token = tauri::async_runtime::spawn_blocking(move || reader.local_token())
        .await
        .ok()
        .flatten()
        .ok_or(SyncError::TokenUnavailable)?;
    put_providers(client, &url, &token, keys).await
}

async fn push_go(
    oss: &Arc<OssState>,
    explicit_base_url: Option<&str>,
    keys: &ResolvedOssKeys,
    at: u64,
) {
    let outcome = push_with_retry(
        &LADDER,
        || oss.revision() != at,
        || put_once(oss, explicit_base_url, keys),
    )
    .await;
    let (gemini_configured, openrouter_configured) =
        (keys.gemini.is_some(), keys.openrouter.is_some());
    match outcome {
        Outcome::Synced => tracing::info!(
            target: "oss", gemini_configured, openrouter_configured, "synced OSS providers to Go API"
        ),
        Outcome::Superseded => tracing::debug!(
            target: "oss", "OSS provider push superseded by a newer save"
        ),
        Outcome::Failed(error) => {
            record_sync_failure(SyncTarget::GoApi);
            tracing::warn!(
                target: "oss", code = error.code(), gemini_configured, openrouter_configured,
                "could not sync OSS providers to Go API after retries"
            );
        }
    }
}

fn notify_daemon_supervisor(supervisor: &Arc<DaemonSupervisor>, openrouter_configured: bool) {
    match supervisor.publish_oss_memory(openrouter_configured) {
        Ok(()) => {
            tracing::info!(target: "oss", openrouter_configured, "synced OSS memory gate to execd")
        }
        Err(error) => {
            record_sync_failure(SyncTarget::Daemon);
            tracing::warn!(
                target: "oss", code = %error.code, openrouter_configured,
                "could not sync OSS memory gate to execd"
            );
        }
    }
}

/// Pushes the latest committed keys to the Go API and reports the memory gate through `daemon`.
pub(crate) async fn sync_with(
    oss: &Arc<OssState>,
    base_url: Option<&str>,
    daemon: impl FnOnce(bool) + Send + 'static,
) {
    let _gate = oss.sync_gate().lock().await;
    let at = oss.revision();
    let keys = oss.resolved_keys();
    let openrouter_configured = keys.openrouter.is_some();
    // The daemon call takes its own locks, so it stays off the async executor.
    let _ = tauri::async_runtime::spawn_blocking(move || daemon(openrouter_configured)).await;
    push_go(oss, base_url, &keys, at).await;
}

/// Syncs the latest committed keys to the Go API and `execd`. Safe to call concurrently and repeatedly.
pub async fn sync_providers(app: &AppHandle, oss: &Arc<OssState>) {
    let supervisor = app
        .try_state::<Arc<DaemonSupervisor>>()
        .map(|state| state.inner().clone());
    let raw_base = std::env::var("EXEC_API_BASE_URL").ok();
    sync_with(oss, raw_base.as_deref(), |openrouter_configured| {
        if let Some(supervisor) = supervisor {
            notify_daemon_supervisor(&supervisor, openrouter_configured);
        }
    })
    .await;
}
