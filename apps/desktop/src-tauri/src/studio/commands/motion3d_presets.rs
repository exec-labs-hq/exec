//! 3D motion preset catalog reading, MCP preset hydration, and `motion3d.place_preset` command flow.
use std::{path::Path, sync::Arc, time::Duration};

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::{json, Value};

use super::super::{admission_with_deadline, call};
use super::{
    glb::install_glb_blob,
    patch::{check_editor_fence, contains_forbidden_key},
    Motion3dCreatePresetArgs, CMD_DEADLINE,
};
use crate::studio::{
    authority, deadline::Deadline, host::errors, manifest, state::StudioState, validation,
    video::motion3d_component,
};
use crate::ui_webview::CallerWebview;

const MAX_PLAYHEAD_FRAME: u64 = 60 * 60 * 60;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComponentPresetsFile {
    presets: Vec<ComponentPresetEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComponentPresetEntry {
    id: String,
    name: String,
    summary: String,
    duration_ms: u64,
    #[serde(default)]
    model_file: Option<String>,
    scene: Value,
}

pub(super) async fn list_presets_value(app_data_dir: &Path) -> Result<Value, ServiceError> {
    let (_, raw) =
        motion3d_component::ensure_and_read_runtime_file(app_data_dir, "presets.json").await?;
    let parsed: ComponentPresetsFile =
        serde_json::from_slice(&raw).map_err(|_| errors::unavailable())?;
    Ok(json!({
        "presets": parsed
            .presets
            .into_iter()
            .map(|p| json!({"id": p.id, "name": p.name, "summary": p.summary, "durationMs": p.duration_ms}))
            .collect::<Vec<_>>()
    }))
}

pub(in crate::studio) async fn load_and_stage_preset_from_app_data(
    app_data_dir: &Path,
    project_dir: &Path,
    preset_id: &str,
) -> Result<(String, Value, Option<String>), ServiceError> {
    let (_, raw) =
        motion3d_component::ensure_and_read_runtime_file(app_data_dir, "presets.json").await?;
    let preset = serde_json::from_slice::<ComponentPresetsFile>(&raw)
        .map_err(|_| errors::unavailable())?
        .presets
        .into_iter()
        .find(|p| p.id == preset_id)
        .ok_or_else(errors::invalid)?;
    if !preset.scene.is_object() || contains_forbidden_key(&preset.scene) {
        return Err(errors::unavailable());
    }
    let glb_hash = if preset.model_file.as_deref() == Some("product-orbit.glb")
        || preset.id == "product-orbit"
    {
        let (_, glb) =
            motion3d_component::ensure_and_read_runtime_file(app_data_dir, "product-orbit.glb")
                .await?;
        Some(install_glb_blob(project_dir, &glb)?)
    } else {
        None
    };
    Ok((preset.name, preset.scene, glb_hash))
}

pub(in crate::studio) async fn load_and_stage_preset_for_mcp(
    state: &StudioState,
    project_dir: &Path,
    preset_id: &str,
    _deadline: Deadline,
) -> Result<(String, Value, Option<String>), ServiceError> {
    load_and_stage_preset_from_app_data(&state.app_data_dir, project_dir, preset_id).await
}

pub(super) async fn create_preset_flow(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    args: Motion3dCreatePresetArgs,
) -> Result<Value, ServiceError> {
    if !manifest::project_id(&args.project_id)
        || validation::id(&args.client_id).is_err()
        || !matches!(
            args.preset_id.as_str(),
            "product-orbit" | "cards-in-depth" | "audio-pulse"
        )
        || args.playhead_frame > MAX_PLAYHEAD_FRAME
    {
        return Err(errors::invalid());
    }
    let (deadline, _adm) = admission_with_deadline(webview, state, CMD_DEADLINE).await?;
    let (project, grant) =
        authority::project(state, &args.project_id, Some(&args.client_id), deadline).await?;
    check_editor_fence(state, &project, &grant, &args.client_id)?;
    let (_, raw) =
        motion3d_component::ensure_and_read_runtime_file(&state.app_data_dir, "presets.json")
            .await?;
    let preset = serde_json::from_slice::<ComponentPresetsFile>(&raw)
        .map_err(|_| errors::unavailable())?
        .presets
        .into_iter()
        .find(|p| p.id == args.preset_id)
        .ok_or_else(errors::invalid)?;
    if !preset.scene.is_object() || contains_forbidden_key(&preset.scene) {
        return Err(errors::unavailable());
    }
    let model_ref = if preset.model_file.as_deref() == Some("product-orbit.glb")
        || preset.id == "product-orbit"
    {
        let (_, glb) = motion3d_component::ensure_and_read_runtime_file(
            &state.app_data_dir,
            "product-orbit.glb",
        )
        .await?;
        let (len, dir) = (glb.len(), project.directory.clone());
        let hash = state
            .blocking(deadline, Duration::from_secs(10), move || {
                install_glb_blob(&dir, &glb)
            })
            .await?;
        Some(json!({ "hash": hash, "ext": "glb", "bytes": len }))
    } else {
        None
    };
    let _slot = tokio::time::timeout(
        deadline.remaining(CMD_DEADLINE)?,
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
        "presetId": preset.id,
        "playheadFrame": args.playhead_frame,
        "scene": preset.scene,
        "name": preset.name,
    });
    if let Some(mref) = model_ref {
        host_args["modelRef"] = mref;
    }
    let reply = call(
        state,
        &project,
        "motion3d.place_preset",
        host_args,
        deadline,
    )
    .await?;
    check_editor_fence(state, &project, &grant, &args.client_id)?;
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VIDEO_MOTION3D_EVENTS_TOTAL,
        &[("event", "scene_written")],
    );
    Ok(reply)
}
