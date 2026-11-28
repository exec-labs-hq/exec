//! Console-gated Tauri commands for 3D motion presets, scene patching, and `.glb` model import.
#[path = "motion3d_glb.rs"]
mod glb;
#[path = "motion3d_patch.rs"]
mod patch;
#[path = "motion3d_presets.rs"]
mod presets;

use std::{collections::BTreeMap, sync::Arc, time::Duration};

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    ipc::{InvokeBody, Request},
    State,
};

use super::admission_with_deadline;
use crate::studio::{
    authority, host::errors, manifest, state::StudioState, validation, video::motion3d_component,
};

pub(in crate::studio) use glb::{install_glb_blob_for_mcp, resolve_motion3d_asset_path};
pub(in crate::studio) use presets::load_and_stage_preset_for_mcp;
#[cfg(test)]
pub(in crate::studio) use presets::load_and_stage_preset_from_app_data;

pub(super) const CMD_DEADLINE: Duration = Duration::from_secs(35);

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Motion3dProjectArgs {
    pub(crate) project_id: String,
    #[serde(default)]
    pub(crate) client_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Motion3dCreatePresetArgs {
    pub(crate) project_id: String,
    pub(crate) client_id: String,
    pub(crate) preset_id: String,
    pub(crate) playhead_frame: u64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Motion3dAssetRefArgs {
    pub(crate) hash: String,
    pub(crate) ext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Motion3dPatchArgs {
    pub(crate) project_id: String,
    pub(crate) client_id: String,
    pub(crate) clip_id: String,
    pub(crate) expected_version: String,
    #[serde(default)]
    pub(crate) shared_scope: Option<String>,
    #[serde(default)]
    pub(crate) assets: Option<BTreeMap<String, Motion3dAssetRefArgs>>,
    pub(crate) ops: Vec<Value>,
}

fn decode_json<T: DeserializeOwned>(body: &InvokeBody) -> Result<T, ServiceError> {
    let InvokeBody::Json(val) = body else {
        return Err(errors::invalid());
    };
    serde_json::from_value(val.clone()).map_err(|_| errors::invalid())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion3d_presets(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args: Motion3dProjectArgs = decode_json(request.body())?;
    if !manifest::project_id(&args.project_id)
        || args
            .client_id
            .as_deref()
            .is_some_and(|c| validation::id(c).is_err())
    {
        return Err(errors::invalid());
    }
    let (deadline, _adm) = admission_with_deadline(&webview, &state, CMD_DEADLINE).await?;
    let (project, grant) = authority::project(
        &state,
        &args.project_id,
        args.client_id.as_deref(),
        deadline,
    )
    .await?;
    if !project.root.is_editor() {
        return Err(errors::invalid());
    }
    state.require_epoch(grant.local_epoch)?;
    presets::list_presets_value(&state.app_data_dir).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion3d_create_preset(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args: Motion3dCreatePresetArgs = decode_json(request.body())?;
    presets::create_preset_flow(&webview, &state, args).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion3d_patch(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    motion3d_component::check_enabled()?;
    let args: Motion3dPatchArgs = decode_json(request.body())?;
    patch::patch_flow(&webview, &state, args).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion3d_import_glb(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    motion3d_component::check_enabled()?;
    let args: Motion3dProjectArgs = decode_json(request.body())?;
    glb::import_glb_flow(&webview, &state, args).await
}
