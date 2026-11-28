//! Strict IPC argument decoders and Host plan parser for `studio_export_*` commands (`SL15`).
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;
use tauri::ipc::InvokeBody;

use crate::studio::video::job::run_types::{
    CapturePageInput, ClipLabelInput, ExportJobRequest, MotionSpanInput, RevealMetaInput,
    SourceRefInput,
};
use crate::studio::video::validate_job_id;
use crate::studio::{
    host::errors,
    manifest,
    state::{Project, RunBinding},
    validation,
};

pub(crate) const ESTIMATE_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const START_DEADLINE: Duration = Duration::from_secs(10);
pub(crate) const CANCEL_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const STATUS_DEADLINE: Duration = Duration::from_secs(5);
pub(crate) const REVEAL_DEADLINE: Duration = Duration::from_secs(5);

pub const AGENT_BUSY_EXPORT_MESSAGE: &str = "The agent is still editing the timeline.";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExportEstimateArgs {
    pub(crate) project_id: String,
    pub(crate) size: Value,
    pub(crate) fps: u32,
    pub(crate) quality: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExportStartArgs {
    pub(crate) project_id: String,
    pub(crate) client_id: String,
    pub(crate) size: Value,
    pub(crate) fps: u32,
    pub(crate) quality: String,
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) folder: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExportJobIdArgs {
    pub(crate) job_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CustomDims {
    width: u32,
    height: u32,
}

pub(crate) fn valid_export_fps(fps: u32) -> bool {
    matches!(fps, 24 | 25 | 30 | 60)
}

pub(crate) fn valid_export_quality(quality: &str) -> bool {
    matches!(quality, "standard" | "draft")
}

pub(crate) fn valid_export_size(size: &Value) -> bool {
    if let Some(preset) = size.as_str() {
        return matches!(preset, "project" | "1080p" | "4k" | "720p");
    }
    let Ok(dims) = serde_json::from_value::<CustomDims>(size.clone()) else {
        return false;
    };
    (240..=3840).contains(&dims.width) && (240..=3840).contains(&dims.height)
}

pub(crate) fn valid_custom_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && name.chars().count() <= 256
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.contains("..")
}

pub(crate) fn valid_requested_folder(folder: &str) -> bool {
    if folder.is_empty() || folder.len() > 4096 || folder.contains('\0') {
        return false;
    }
    let path = Path::new(folder);
    path.is_absolute() && !path.components().any(|c| matches!(c, Component::ParentDir))
}

pub(crate) fn decode_estimate_args(body: &InvokeBody) -> Result<ExportEstimateArgs, ServiceError> {
    let InvokeBody::Json(value) = body else {
        return Err(errors::invalid());
    };
    let args: ExportEstimateArgs =
        serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?;
    if !manifest::project_id(&args.project_id)
        || !valid_export_size(&args.size)
        || !valid_export_fps(args.fps)
        || !valid_export_quality(&args.quality)
    {
        return Err(errors::invalid());
    }
    Ok(args)
}

pub(crate) fn decode_start_args(body: &InvokeBody) -> Result<ExportStartArgs, ServiceError> {
    let InvokeBody::Json(value) = body else {
        return Err(errors::invalid());
    };
    let args: ExportStartArgs =
        serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?;
    if !manifest::project_id(&args.project_id)
        || validation::id(&args.client_id).is_err()
        || !valid_export_size(&args.size)
        || !valid_export_fps(args.fps)
        || !valid_export_quality(&args.quality)
        || args.name.as_deref().is_some_and(|n| !valid_custom_name(n))
        || args
            .folder
            .as_deref()
            .is_some_and(|f| !valid_requested_folder(f))
    {
        return Err(errors::invalid());
    }
    Ok(args)
}

pub(crate) fn decode_job_id_args(body: &InvokeBody) -> Result<ExportJobIdArgs, ServiceError> {
    let InvokeBody::Json(value) = body else {
        return Err(errors::invalid());
    };
    let args: ExportJobIdArgs =
        serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?;
    if !validate_job_id(&args.job_id) {
        return Err(errors::invalid());
    }
    Ok(args)
}

pub(crate) fn validate_estimate_response(value: &Value) -> Result<(), ServiceError> {
    let obj = value.as_object().ok_or_else(errors::unavailable)?;
    let num = |k: &str| {
        obj.get(k)
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
    };
    if obj.len() != 4
        || !num("estSeconds")
        || !num("estPeakMb")
        || !num("motionSeconds")
        || obj.get("bytes").and_then(Value::as_u64).is_none()
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

pub(crate) fn has_active_project_run(project: &Project) -> Result<bool, ServiceError> {
    let runs = project.runs.lock().map_err(|_| errors::unavailable())?;
    Ok(runs.values().any(RunBinding::blocks_replacement))
}

pub(crate) fn check_export_surface(project: &Project) -> Result<(), ServiceError> {
    if project.root.is_editor() {
        return Ok(());
    }
    if project.grant.read_only
        && manifest::read(&project.directory)
            .ok()
            .is_some_and(|m| m.timeline.as_ref().is_some_and(Value::is_object))
    {
        return Ok(());
    }
    Err(errors::invalid())
}

pub(crate) fn ensure_export_folder_granted(
    folder: Option<&str>,
) -> Result<Option<PathBuf>, ServiceError> {
    let Some(raw) = folder else {
        return Ok(None);
    };
    let path = Path::new(raw);
    if !crate::fs::commands::dialog::is_picked_folder_granted(path) {
        return Err(ServiceError::new(
            "not_allowed",
            "Choose an export folder in Exec before saving there.",
            false,
        ));
    }
    Ok(Some(path.to_path_buf()))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostStartPlan {
    project_title: String,
    spec: Value,
    motion_spans: Vec<MotionSpanInput>,
    media: Vec<SourceRefInput>,
    clips: Vec<ClipLabelInput>,
    plan_hash: String,
    estimate: HostEstimatePayload,
    #[serde(default)]
    capture_page: Option<HostCapturePage>,
}

#[derive(Deserialize)]
struct HostEstimatePayload {
    bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostCapturePage {
    html: String,
    width: u32,
    height: u32,
    fps: u32,
    assets: Vec<SourceRefInput>,
    #[serde(default)]
    asset_keys: BTreeMap<String, SourceRefInput>,
    #[serde(default)]
    needs_motion3d: bool,
}

pub(crate) fn parse_host_start_plan(
    value: Value,
    job_id: String,
    project_id: String,
    custom_name: Option<String>,
    requested_folder: Option<PathBuf>,
    reveal_meta: RevealMetaInput,
) -> Result<ExportJobRequest, ServiceError> {
    let parsed: HostStartPlan = serde_json::from_value(value).map_err(|_| errors::unavailable())?;
    if parsed.plan_hash.len() != 64 || !parsed.plan_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(errors::unavailable());
    }
    let capture_page = parsed.capture_page.map(|cp| CapturePageInput {
        html: cp.html,
        width: cp.width,
        height: cp.height,
        fps: cp.fps,
        assets: cp.assets,
        asset_keys: cp.asset_keys,
        vendor_dir_override: None,
        needs_motion3d: cp.needs_motion3d,
    });
    Ok(ExportJobRequest {
        job_id,
        project_id,
        project_title: parsed.project_title,
        custom_name,
        requested_folder,
        default_downloads_dir: None,
        timestamp_override: None,
        plan_hash: parsed.plan_hash,
        est_bytes: parsed.estimate.bytes,
        spec: parsed.spec,
        motion_spans: parsed.motion_spans,
        capture_page,
        clips: parsed.clips,
        media: parsed.media,
        reveal_meta: Some(reveal_meta),
    })
}
