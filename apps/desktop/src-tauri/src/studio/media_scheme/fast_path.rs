//! Fast-path range serving for leased audio and video over `exec-studio://` (SL04).
//!
//! Enforces a 2 MiB per-response byte cap, a dedicated 4-permit worker semaphore with a bounded
//! 32-waiter queue (2 s timeout), and atomic lease verification with zero daemon round trips.
use std::sync::Arc;
use std::time::Duration;

use tauri::http::{header, Request, Response, StatusCode};

use super::{derived, ranges, SchemeTarget};
use crate::studio::{
    manifest::MediaKind,
    media_lease::{is_hex_token, MediaLeaseTable, VerifiedLease},
    media_registry::MediaRegistry,
};

pub(crate) const MAX_AV_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const AV_WORKER_PERMITS: usize = 4;
pub(crate) const AV_MAX_WAITERS: usize = 32;
pub(crate) const AV_WAIT_TIMEOUT: Duration = Duration::from_secs(2);
pub(crate) const LEASE_HEADER: &str = "x-studio-lease";
const MAX_QUERY_BYTES: usize = 256;

pub(crate) struct AvWorkerPool {
    permits: Arc<tokio::sync::Semaphore>,
    waiters: Arc<tokio::sync::Semaphore>,
    wait_timeout: Duration,
}

impl AvWorkerPool {
    pub(crate) fn new() -> Arc<Self> {
        Self::build(AV_WORKER_PERMITS, AV_MAX_WAITERS, AV_WAIT_TIMEOUT)
    }

    #[cfg(test)]
    pub(crate) fn with_limits(
        permits: usize,
        max_waiters: usize,
        wait_timeout: Duration,
    ) -> Arc<Self> {
        Self::build(permits, max_waiters, wait_timeout)
    }

    fn build(permits: usize, max_waiters: usize, wait_timeout: Duration) -> Arc<Self> {
        Arc::new(Self {
            permits: Arc::new(tokio::sync::Semaphore::new(permits)),
            waiters: Arc::new(tokio::sync::Semaphore::new(max_waiters)),
            wait_timeout,
        })
    }

    pub(crate) async fn acquire(&self) -> Result<tokio::sync::OwnedSemaphorePermit, StatusCode> {
        if let Ok(permit) = self.permits.clone().try_acquire_owned() {
            return Ok(permit);
        }
        let Ok(_waiter) = self.waiters.clone().try_acquire_owned() else {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        };
        match tokio::time::timeout(self.wait_timeout, self.permits.clone().acquire_owned()).await {
            Ok(Ok(permit)) => Ok(permit),
            _ => Err(StatusCode::SERVICE_UNAVAILABLE),
        }
    }
}

pub(super) fn is_av_target(target: &SchemeTarget) -> bool {
    match target {
        SchemeTarget::Original {
            kind: MediaKind::Video | MediaKind::Audio,
            ..
        } => true,
        SchemeTarget::Derived { file, .. } => file == "proxy-v1.mp4",
        SchemeTarget::Original {
            kind: MediaKind::Image,
            ..
        }
        | SchemeTarget::Motion { .. }
        | SchemeTarget::Motion3d { .. }
        | SchemeTarget::Model { .. }
        | SchemeTarget::RuntimeMotion3d { .. }
        | SchemeTarget::Font { .. }
        | SchemeTarget::Export { .. }
        | SchemeTarget::GeneratedAudio { .. } => false,
    }
}

pub(super) fn extract_lease_token(
    request: &Request<Vec<u8>>,
) -> Result<Option<String>, StatusCode> {
    let mut query_token: Option<String> = None;
    if let Some(query) = request.uri().query() {
        if query.len() > MAX_QUERY_BYTES {
            return Err(StatusCode::FORBIDDEN);
        }
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            let Some(("lease", value)) = pair.split_once('=') else {
                return Err(StatusCode::FORBIDDEN);
            };
            if query_token.is_some() || !is_hex_token(value) {
                return Err(StatusCode::FORBIDDEN);
            }
            query_token = Some(value.to_owned());
        }
    }

    let mut header_token: Option<String> = None;
    let mut values = request.headers().get_all(LEASE_HEADER).iter();
    if let Some(first) = values.next() {
        if values.next().is_some() {
            return Err(StatusCode::FORBIDDEN);
        }
        let text = first.to_str().map_err(|_| StatusCode::FORBIDDEN)?;
        if !is_hex_token(text) {
            return Err(StatusCode::FORBIDDEN);
        }
        header_token = Some(text.to_owned());
    }

    match (query_token, header_token) {
        (Some(q), Some(h)) if q != h => Err(StatusCode::FORBIDDEN),
        (Some(q), _) => Ok(Some(q)),
        (None, Some(h)) => Ok(Some(h)),
        (None, None) => Ok(None),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn serve_av_fast_path<E, A>(
    webview_label: &str,
    target: SchemeTarget,
    range: Option<String>,
    lease_token: Option<String>,
    leases: &MediaLeaseTable,
    media: &Arc<MediaRegistry>,
    av_pool: &AvWorkerPool,
    current_epoch: E,
    check_admitted: A,
) -> Result<Response<Vec<u8>>, StatusCode>
where
    E: Fn() -> Result<u64, StatusCode> + Send + Sync + 'static,
    A: Fn(&VerifiedLease) -> Result<(), StatusCode> + Send + Sync + 'static,
{
    let token = lease_token.ok_or(StatusCode::FORBIDDEN)?;
    let epoch = current_epoch()?;
    let verified = leases.verify(
        webview_label,
        target.project_id(),
        target.hash(),
        &token,
        epoch,
    )?;
    check_admitted(&verified)?;

    let permit = av_pool.acquire().await?;
    if !verified.still_valid(current_epoch()?) {
        return Err(StatusCode::FORBIDDEN);
    }
    check_admitted(&verified)?;

    let project = verified.project.clone();
    let registry = media.clone();
    let response = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        read_av_target(&project, &registry, target, range.as_deref())
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)??;

    if !verified.still_valid(current_epoch()?) {
        return Err(StatusCode::FORBIDDEN);
    }
    check_admitted(&verified)?;
    Ok(response)
}

pub(super) async fn serve_state_leased(
    state: Arc<crate::studio::state::StudioState>,
    label: String,
    target: SchemeTarget,
    range: Option<String>,
    token: String,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let epoch_state = state.clone();
    let project_state = state.clone();
    let project_id = target.project_id().to_owned();
    serve_av_fast_path(
        &label,
        target,
        range,
        Some(token),
        &state.media_leases,
        &state.media,
        &state.av_workers,
        move || {
            let epoch = epoch_state.auth.transition_epoch();
            epoch_state
                .require_epoch(epoch)
                .map_err(|_| StatusCode::FORBIDDEN)?;
            Ok(epoch)
        },
        move |verified| {
            super::require_current_project(
                &verified.project,
                verified.project_generation,
                project_state.project(&project_id, None),
            )
            .map_err(|_| StatusCode::FORBIDDEN)
        },
    )
    .await
}

fn read_av_target(
    project: &Arc<crate::studio::state::Project>,
    registry: &MediaRegistry,
    target: SchemeTarget,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    match target {
        SchemeTarget::Original { hash, ext, .. } => {
            let media = registry
                .resolve(project, &hash, &ext)
                .map_err(|_| StatusCode::FORBIDDEN)?;
            let size = media.size();
            let (start, end, partial) = match range {
                Some(spec) => {
                    let (s, e) = ranges::parse_range_capped(spec, size, MAX_AV_RESPONSE_BYTES)
                        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
                    (s, e, true)
                }
                None => (
                    0,
                    size.saturating_sub(1).min(MAX_AV_RESPONSE_BYTES as u64 - 1),
                    size > MAX_AV_RESPONSE_BYTES as u64,
                ),
            };
            let length = (end - start + 1) as usize;
            let bytes = media
                .read(start, length)
                .map_err(|_| StatusCode::FORBIDDEN)?;
            let mut builder = Response::builder()
                .status(if partial {
                    StatusCode::PARTIAL_CONTENT
                } else {
                    StatusCode::OK
                })
                .header(header::CONTENT_TYPE, media.mime)
                .header(header::CONTENT_LENGTH, bytes.len())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CACHE_CONTROL, "no-store")
                .header("X-Content-Type-Options", "nosniff");
            if partial {
                builder =
                    builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
            }
            builder
                .body(bytes)
                .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
        }
        SchemeTarget::Derived { hash, file, .. } => {
            let is_video = project
                .media
                .lock()
                .ok()
                .and_then(|m| m.get(&hash).map(|entry| entry.resolved_kind()))
                == Some(MediaKind::Video);
            if !is_video {
                return Err(StatusCode::FORBIDDEN);
            }
            derived::read_derived_response_capped(
                project,
                &hash,
                &file,
                range,
                MAX_AV_RESPONSE_BYTES,
                true,
            )
        }
        SchemeTarget::Motion { .. }
        | SchemeTarget::Motion3d { .. }
        | SchemeTarget::Model { .. }
        | SchemeTarget::RuntimeMotion3d { .. }
        | SchemeTarget::Font { .. }
        | SchemeTarget::Export { .. }
        | SchemeTarget::GeneratedAudio { .. } => Err(StatusCode::FORBIDDEN),
    }
}
