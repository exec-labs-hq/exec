//! Per-canvas 1-in-flight write serialization and read-only fence for timeline and motion writes.
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::OwnedSemaphorePermit;

use crate::studio::{
    authority::Grant,
    commands::load_and_stage_preset_for_mcp,
    deadline::Deadline,
    host::errors as host_errors,
    state::{Project, StudioState},
};

pub(in crate::studio::mcp) fn require_writable_grant(
    mutating: bool,
    grant: &Grant,
    project: &Project,
) -> Result<(), ServiceError> {
    if mutating && (grant.read_only || project.grant.read_only) {
        return Err(ServiceError::new(
            "not_allowed",
            "This canvas is view only.",
            false,
        ));
    }
    Ok(())
}

pub(in crate::studio::mcp) async fn acquire_timeline_write_if_needed(
    tool: &str,
    project: &Project,
    deadline: Deadline,
) -> Result<Option<OwnedSemaphorePermit>, ServiceError> {
    if !matches!(tool, "video_timeline_edit" | "video_motion_write") {
        return Ok(None);
    }
    let permit = tokio::time::timeout(
        deadline.remaining(Duration::from_secs(15))?,
        project.timeline_write.clone().acquire_owned(),
    )
    .await
    .map_err(|_| host_errors::timeout())?
    .map_err(|_| host_errors::unavailable())?;
    Ok(Some(permit))
}

pub(in crate::studio::mcp) async fn hydrate_motion3d_preset_if_needed(
    state: &StudioState,
    project: &Project,
    envelope: &mut Value,
    deadline: Deadline,
) -> Result<(), ServiceError> {
    if envelope.get("tool").and_then(Value::as_str) != Some("video_motion_write") {
        return Ok(());
    }
    let Some(preset_id) = envelope
        .pointer("/args/from_preset")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return Ok(());
    };
    let (default_name, scene, glb_hash) =
        load_and_stage_preset_for_mcp(state, &project.directory, &preset_id, deadline).await?;
    if let Some(args_obj) = envelope.get_mut("args").and_then(Value::as_object_mut) {
        args_obj.remove("from_preset");
        args_obj.insert("scene3d".into(), scene);
        if !args_obj.contains_key("name") {
            args_obj.insert("name".into(), json!(default_name));
        }
        if let Some(hash) = glb_hash {
            let assets = args_obj
                .entry("assets")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .ok_or_else(host_errors::invalid)?;
            assets.entry("device").or_insert_with(|| json!(hash));
        }
    }
    Ok(())
}
