//! `studio_media_lease`: mints a short-lived playback lease for an audio or video asset (5 s deadline).
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::studio::{
    authority, commands::admission_with_deadline, host::errors, manifest, state::StudioState,
};

const LEASE_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MediaLeaseArgs {
    pub(crate) project_id: String,
    pub(crate) hash: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaLeaseResponse {
    pub(crate) token: String,
    pub(crate) expires_in_ms: u64,
}

pub(crate) fn decode_media_lease_args(body: &InvokeBody) -> Result<MediaLeaseArgs, ServiceError> {
    let args: MediaLeaseArgs = match body {
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?
        }
        InvokeBody::Raw(_) => return Err(errors::invalid()),
    };
    if !manifest::project_id(&args.project_id) || !manifest::sha1_hex(&args.hash) {
        return Err(errors::invalid());
    }
    Ok(args)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_lease(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_media_lease_args(request.body())?;
    let (deadline, _admission) = admission_with_deadline(&webview, &state, LEASE_DEADLINE).await?;
    let prelim = state.project(&args.project_id, None)?;
    let media_entry = prelim
        .media
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(&args.hash)
        .cloned()
        .ok_or_else(errors::invalid)?;
    if !matches!(
        media_entry.resolved_kind(),
        manifest::MediaKind::Video | manifest::MediaKind::Audio
    ) {
        return Err(errors::invalid());
    }
    let registry = state.media.clone();
    let check_project = prelim.clone();
    let check_hash = args.hash.clone();
    let ext = media_entry.ext;
    state
        .blocking(deadline, Duration::from_secs(4), move || {
            registry
                .resolve_media_path(&check_project, &check_hash, &ext)
                .map(|_| ())
        })
        .await?;

    // Single daemon authorization check right before minting the in-memory lease.
    let (project, grant) =
        authority::project_readable(&state, &args.project_id, None, deadline).await?;
    if !Arc::ptr_eq(&prelim, &project) {
        return Err(errors::unavailable());
    }
    state.require_epoch(grant.local_epoch)?;
    let (token, expires_in_ms) =
        state
            .media_leases
            .issue(webview.label(), &project, &args.hash, grant.local_epoch)?;
    serde_json::to_value(MediaLeaseResponse {
        token,
        expires_in_ms,
    })
    .map_err(|_| errors::unavailable())
}
