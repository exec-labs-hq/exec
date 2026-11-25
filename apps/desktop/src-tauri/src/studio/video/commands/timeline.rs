//! `studio_timeline_edit`: atomic Console timeline mutation (10 s deadline, 1..=64 ops).
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::studio::{
    authority::{self, Grant},
    commands::{admission_with_deadline, call},
    host::errors,
    manifest,
    state::{Project, StudioState},
    validation,
};

pub const MAX_TIMELINE_OPS: usize = 64;
const MAX_OPS_BYTES: usize = 256 * 1024;
pub(crate) const TIMELINE_EDIT_DEADLINE: Duration = Duration::from_secs(10);

pub(crate) const ALLOWED_TIMELINE_OPS: &[&str] = &[
    "track_add",
    "track_set",
    "track_move",
    "track_remove",
    "settings",
    "place",
    "move",
    "trim",
    "split",
    "remove",
    "duplicate",
    "set",
    "replace_source",
    "storyboard",
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TimelineEditArgs {
    pub(crate) project_id: String,
    pub(crate) client_id: String,
    pub(crate) ops: Vec<Value>,
}

fn valid_param_map(value: &Value) -> bool {
    value.as_object().is_some_and(|params| {
        params
            .values()
            .all(|val| val.is_string() || val.is_number() || val.is_boolean())
    })
}

fn valid_clip_or_patch(value: &Value) -> bool {
    value.as_object().is_some_and(|map| {
        map.iter().all(|(key, child)| {
            if key == "params" {
                valid_param_map(child)
            } else {
                !matches!(key.as_str(), "path" | "url") && !contains_forbidden_key(child)
            }
        })
    })
}

fn contains_forbidden_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(key, child)| {
            matches!(key.as_str(), "path" | "url") || contains_forbidden_key(child)
        }),
        Value::Array(items) => items.iter().any(contains_forbidden_key),
        _ => false,
    }
}

fn valid_op_fields(map: &serde_json::Map<String, Value>) -> bool {
    map.iter().all(|(key, child)| match key.as_str() {
        "path" | "url" => false,
        "clip" | "patch" => valid_clip_or_patch(child),
        _ => !contains_forbidden_key(child),
    })
}

pub(crate) fn validate_timeline_ops(ops: &[Value]) -> Result<(), ServiceError> {
    if ops.is_empty() || ops.len() > MAX_TIMELINE_OPS {
        return Err(errors::invalid());
    }
    let mut byte_estimate = 2usize;
    for item in ops {
        let Some(map) = item.as_object() else {
            return Err(errors::invalid());
        };
        let Some(op_name) = map.get("op").and_then(Value::as_str) else {
            return Err(errors::invalid());
        };
        if !ALLOWED_TIMELINE_OPS.contains(&op_name) || !valid_op_fields(map) {
            return Err(errors::invalid());
        }
        let encoded_len = serde_json::to_vec(item)
            .map_err(|_| errors::invalid())?
            .len();
        byte_estimate = byte_estimate.saturating_add(encoded_len + 1);
        if byte_estimate > MAX_OPS_BYTES {
            return Err(errors::invalid());
        }
    }
    Ok(())
}

pub(crate) fn decode_timeline_edit_args(
    body: &InvokeBody,
) -> Result<TimelineEditArgs, ServiceError> {
    let args: TimelineEditArgs = match body {
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?
        }
        InvokeBody::Raw(_) => return Err(errors::invalid()),
    };
    if !manifest::project_id(&args.project_id) || validation::id(&args.client_id).is_err() {
        return Err(errors::invalid());
    }
    validate_timeline_ops(&args.ops)?;
    Ok(args)
}

pub(crate) fn check_timeline_edit_fence(
    project: &Arc<Project>,
    current: &Arc<Project>,
    grant: &Grant,
    client_active: bool,
    host_generation: u64,
) -> Result<(), ServiceError> {
    if !project.root.is_editor() || !current.root.is_editor() {
        return Err(errors::invalid());
    }
    if grant.read_only || project.grant.read_only {
        return Err(ServiceError::new(
            "read_only",
            "This chat is archived. Restore it to make changes.",
            false,
        ));
    }
    if !client_active {
        return Err(ServiceError::new(
            "not_found",
            "Open this canvas again to continue.",
            false,
        ));
    }
    authority::same_grant(&project.grant, grant)?;
    if !Arc::ptr_eq(project, current)
        || project.generation.load(Ordering::Acquire) != host_generation
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

pub(crate) fn validate_timeline_edit_response(value: &Value) -> Result<(), ServiceError> {
    let object = value.as_object().ok_or_else(errors::unavailable)?;
    if let Some(err_val) = object.get("error") {
        if object.len() != 1 {
            return Err(errors::unavailable());
        }
        let err = err_val.as_object().ok_or_else(errors::unavailable)?;
        if err.len() != 3
            || err
                .get("code")
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
            || err.get("op_index").and_then(Value::as_u64).is_none()
            || err.get("message").and_then(Value::as_str).is_none()
        {
            return Err(errors::unavailable());
        }
        return Ok(());
    }
    let string_list = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|items| items.iter().all(Value::is_string))
    };
    if object.len() != 5
        || object.get("applied").and_then(Value::as_u64).is_none()
        || !string_list("created")
        || !string_list("changed")
        || object.get("durationF").and_then(Value::as_u64).is_none()
        || !string_list("warnings")
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_timeline_edit(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_timeline_edit_args(request.body())?;
    let (deadline, _admission) =
        admission_with_deadline(&webview, &state, TIMELINE_EDIT_DEADLINE).await?;
    let (project, grant) =
        authority::project(&state, &args.project_id, Some(&args.client_id), deadline).await?;
    let _write_slot = tokio::time::timeout(
        deadline.remaining(TIMELINE_EDIT_DEADLINE)?,
        project.timeline_write.clone().acquire_owned(),
    )
    .await
    .map_err(|_| errors::timeout())?
    .map_err(|_| errors::unavailable())?;

    let host_generation = state.host.generation();
    let client_active = project
        .clients
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(&args.client_id)
        .is_some_and(|binding| binding.active(host_generation));
    check_timeline_edit_fence(&project, &project, &grant, client_active, host_generation)?;

    let value = call(
        &state,
        &project,
        "timeline.edit",
        json!({
            "projectId": args.project_id,
            "clientId": args.client_id,
            "actor": grant.actor,
            "ops": args.ops,
        }),
        deadline,
    )
    .await?;

    let current = state.project(&args.project_id, Some(&args.client_id))?;
    let still_active = current
        .clients
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(&args.client_id)
        .is_some_and(|binding| binding.active(host_generation));
    check_timeline_edit_fence(&project, &current, &grant, still_active, host_generation)?;
    validate_timeline_edit_response(&value)?;
    Ok(value)
}
