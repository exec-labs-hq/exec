//! `studio_media_derive_status`: bounded read-only derive status lookup (5 s deadline, Console only).
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::studio::{
    authority, authority_observation::AuthorityClock, commands::admission_with_deadline,
    host::errors, manifest, state::StudioState, video::derive::derived_root,
};

pub const MAX_DERIVE_STATUS_HASHES: usize = 64;
const DERIVE_STATUS_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeriveStatusArgs {
    pub(crate) project_id: String,
    pub(crate) hashes: Vec<String>,
}

pub(crate) fn decode_derive_status_args(
    body: &InvokeBody,
) -> Result<DeriveStatusArgs, ServiceError> {
    let args: DeriveStatusArgs = match body {
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?
        }
        InvokeBody::Raw(_) => return Err(errors::invalid()),
    };
    if !manifest::project_id(&args.project_id)
        || args.hashes.len() > MAX_DERIVE_STATUS_HASHES
        || args.hashes.iter().any(|hash| !manifest::sha1_hex(hash))
    {
        return Err(errors::invalid());
    }
    Ok(args)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_media_derive_status(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_derive_status_args(request.body())?;
    let (deadline, _admission) =
        admission_with_deadline(&webview, &state, DERIVE_STATUS_DEADLINE).await?;
    let (project, grant) =
        authority::project_readable(&state, &args.project_id, None, deadline).await?;
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let derive = state.derive.clone();
    let project_id = project.id.clone();
    let root = derived_root(&project.directory);
    let hashes = args.hashes;

    let statuses = state
        .blocking(deadline, Duration::from_secs(4), move || {
            let mut map = BTreeMap::new();
            for hash in hashes {
                let status = derive.status_for(&project_id, &root, &hash);
                map.insert(hash, status);
            }
            Ok(map)
        })
        .await?;

    let latest = if grant.read_only {
        authority::authorize_readable_observed(
            &state,
            &grant.thread_id,
            deadline,
            AuthorityClock::inert(),
        )
        .await?
    } else {
        authority::authorize(&state, &grant.thread_id, deadline).await?
    };
    authority::same_grant(&grant, &latest)?;
    state.require_epoch(grant.local_epoch)?;
    let current = state.project(&args.project_id, None)?;
    if !Arc::ptr_eq(&current, &project)
        || current
            .generation
            .load(std::sync::atomic::Ordering::Acquire)
            != generation
    {
        return Err(errors::unavailable());
    }
    serde_json::to_value(statuses).map_err(|_| errors::unavailable())
}
