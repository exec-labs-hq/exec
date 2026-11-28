//! Scene patch validation, editor timeline fence checks, and `motion3d.patch` dispatch.
use std::{sync::Arc, time::Duration};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::super::{admission_with_deadline, call};
use super::Motion3dPatchArgs;
use crate::studio::{
    authority::{self, Grant},
    host::errors,
    manifest,
    state::{Project, StudioState},
    validation,
    video::commands::timeline::check_timeline_edit_fence,
};
use crate::ui_webview::CallerWebview;

const PATCH_DEADLINE: Duration = Duration::from_secs(15);
const MAX_PATCH_OPS: usize = 64;
const MAX_PATCH_BYTES: usize = 262_144;

pub(super) fn contains_forbidden_key(value: &Value) -> bool {
    match value {
        Value::Object(m) => m
            .iter()
            .any(|(k, v)| matches!(k.as_str(), "path" | "url") || contains_forbidden_key(v)),
        Value::Array(items) => items.iter().any(contains_forbidden_key),
        _ => false,
    }
}
fn valid_asset_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && !matches!(
            key,
            "path" | "url" | "__proto__" | "constructor" | "prototype"
        )
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn check_editor_fence(
    state: &StudioState,
    project: &Arc<Project>,
    grant: &Grant,
    client_id: &str,
) -> Result<(), ServiceError> {
    let host_gen = state.host.generation();
    let current = state.project(&project.id, Some(client_id))?;
    let active = current
        .clients
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(client_id)
        .is_some_and(|b| b.active(host_gen));
    check_timeline_edit_fence(project, &current, grant, active, host_gen)
}

pub(super) async fn patch_flow(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    args: Motion3dPatchArgs,
) -> Result<Value, ServiceError> {
    let valid_assets = args.assets.as_ref().is_none_or(|m| {
        m.len() <= 32
            && m.iter().all(|(k, v)| {
                valid_asset_key(k)
                    && manifest::sha1_hex(&v.hash)
                    && matches!(v.ext.as_str(), "glb" | "png" | "jpg" | "jpeg" | "webp")
            })
    });
    let ops_bytes = serde_json::to_vec(&args.ops).map_or(usize::MAX, |b| b.len());
    if !manifest::project_id(&args.project_id)
        || validation::id(&args.client_id).is_err()
        || args.clip_id.is_empty()
        || args.clip_id.len() > 64
        || args.expected_version.is_empty()
        || args.expected_version.len() > 80
        || args
            .shared_scope
            .as_deref()
            .is_some_and(|s| !matches!(s, "single" | "all"))
        || !valid_assets
        || args.ops.is_empty()
        || args.ops.len() > MAX_PATCH_OPS
        || ops_bytes > MAX_PATCH_BYTES
        || args
            .ops
            .iter()
            .any(|op| !op.is_object() || contains_forbidden_key(op))
    {
        return Err(errors::invalid());
    }
    let (deadline, _adm) = admission_with_deadline(webview, state, PATCH_DEADLINE).await?;
    let (project, grant) =
        authority::project(state, &args.project_id, Some(&args.client_id), deadline).await?;
    let _slot = tokio::time::timeout(
        deadline.remaining(PATCH_DEADLINE)?,
        project.timeline_write.clone().acquire_owned(),
    )
    .await
    .map_err(|_| errors::timeout())?
    .map_err(|_| errors::unavailable())?;
    check_editor_fence(state, &project, &grant, &args.client_id)?;
    let mut host_args = json!({
        "projectId": args.project_id,
        "clientId": args.client_id,
        "actor": grant.actor,
        "clipId": args.clip_id,
        "expectedVersion": args.expected_version,
        "ops": args.ops,
    });
    if let Some(scope) = args.shared_scope {
        host_args["sharedScope"] = json!(scope);
    }
    if let Some(assets) = args.assets {
        host_args["assets"] = serde_json::to_value(assets).map_err(|_| errors::invalid())?;
    }
    let reply = call(state, &project, "motion3d.patch", host_args, deadline).await?;
    check_editor_fence(state, &project, &grant, &args.client_id)?;
    Ok(reply)
}
