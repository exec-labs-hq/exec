//! `video_timeline_look` argument validation, full-timeline capture, and `<= 640 KiB` contact sheet (`SL16`).

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolImage, ToolOutput};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::authority_call::Recheck;
use super::host_call::{open_video, Failure};
use super::video_call::resolve_project_asset;
use crate::studio::{
    commands::call_checked,
    deadline::Deadline,
    host::errors as host_errors,
    state::StudioState,
    video::{
        contact_sheet::{
            build_contact_sheet_from_paths, ContactSheet, MAX_CONTACT_SHEET_JPEG_BYTES,
        },
        helper::{resolve_helper_binary, HelperConfig},
        helper_call::{
            run_capture_jobs, CaptureJobItem, CapturePageSpec, HeavyJobScope, StagedAsset,
        },
    },
};

const MAX_LOOK_TIMES: usize = 6;
const MAX_LOOK_SECONDS: f64 = 1800.0;
const DEFAULT_LOOK_WIDTH: u32 = 640;
const MAX_LOOK_WIDTH: u32 = 960;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct TimelineLookArgs {
    pub(super) times: Vec<f64>,
    pub(super) width: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompiledLookReply {
    html: String,
    width: u32,
    height: u32,
    fps: u32,
    duration_f: u64,
    assets: Vec<LookAssetRef>,
    #[serde(default)]
    asset_keys: BTreeMap<String, LookAssetRef>,
}

#[derive(Deserialize)]
struct LookAssetRef {
    hash: String,
    ext: String,
}

pub(super) fn parse_timeline_look_args(
    args: &Map<String, Value>,
) -> Result<TimelineLookArgs, ServiceError> {
    let items = args
        .get("times")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty() && arr.len() <= MAX_LOOK_TIMES)
        .ok_or_else(host_errors::invalid)?;

    let mut times = Vec::with_capacity(items.len());
    for item in items {
        let num = item.as_f64().ok_or_else(host_errors::invalid)?;
        if !num.is_finite() || !(0.0..=MAX_LOOK_SECONDS).contains(&num) {
            return Err(host_errors::invalid());
        }
        times.push(num);
    }

    let width = match args.get("width") {
        None => DEFAULT_LOOK_WIDTH,
        Some(raw) => {
            let w = raw
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())
                .ok_or_else(host_errors::invalid)?;
            if !(1..=MAX_LOOK_WIDTH).contains(&w) {
                return Err(host_errors::invalid());
            }
            w
        }
    };

    Ok(TimelineLookArgs { times, width })
}

pub(super) fn clamp_look_schedule(
    times: &[f64],
    duration_f: u64,
    fps: u32,
) -> (Vec<f64>, Vec<String>) {
    let safe_fps = f64::from(fps.max(1));
    let safe_dur_f = duration_f.max(1);
    let last_frame_s = (safe_dur_f.saturating_sub(1) as f64) / safe_fps;

    let mut clamped = Vec::with_capacity(times.len());
    let mut labels = Vec::with_capacity(times.len());
    for &raw_t in times {
        let t = raw_t.clamp(0.0, last_frame_s);
        let rounded = (t * 10_000.0).round() / 10_000.0;
        clamped.push(rounded);
        labels.push(format!("{rounded:.2}s"));
    }
    (clamped, labels)
}

pub(super) fn build_timeline_look_output(
    times: Vec<f64>,
    duration_f: u64,
    sheet: ContactSheet,
) -> ToolOutput {
    let b64 = base64::engine::general_purpose::STANDARD.encode(&sheet.jpeg_bytes);
    ToolOutput {
        value: json!({
            "times": times,
            "duration_f": duration_f,
        }),
        image: Some(ToolImage {
            mime_type: "image/jpeg".to_owned(),
            data: b64,
        }),
    }
}

pub(super) async fn run_timeline_look(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_timeline_look_args(args)?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;

    let host_reply = call_checked(
        state,
        &opened.project,
        "timeline.compile_look",
        json!({ "projectId": opened.project.id }),
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(Failure::Late)?;

    let compiled: CompiledLookReply =
        serde_json::from_value(host_reply).map_err(|_| host_errors::unavailable())?;

    let mut staged_assets = Vec::new();
    for src in &compiled.assets {
        let path = resolve_project_asset(state, &opened, &src.hash, &src.ext, deadline).await?;
        staged_assets.push(StagedAsset {
            key: format!("assets/{}.{}", src.hash, src.ext),
            path: path.clone(),
        });
        staged_assets.push(StagedAsset {
            key: src.hash.clone(),
            path,
        });
    }
    for (asset_key, src) in &compiled.asset_keys {
        let path = resolve_project_asset(state, &opened, &src.hash, &src.ext, deadline).await?;
        staged_assets.push(StagedAsset {
            key: asset_key.clone(),
            path,
        });
    }

    let executable = resolve_helper_binary().map_err(|_| {
        ServiceError::new(
            "engine_unavailable",
            "Media processing is unavailable in this build.",
            false,
        )
    })?;
    let mut config = HelperConfig::new(executable, state.app_data_dir.clone());
    config.deadline_override = Some(
        deadline
            .0
            .saturating_duration_since(Instant::now())
            .min(Duration::from_secs(60)),
    );

    let (clamped_times, labels) =
        clamp_look_schedule(&parsed.times, compiled.duration_f, compiled.fps);
    let job_id = format!("tlook_{}", uuid::Uuid::new_v4().simple());
    let page = CapturePageSpec {
        html: compiled.html,
        width: compiled.width,
        height: compiled.height,
        fps: compiled.fps,
        assets: staged_assets,
        vendor_dir_override: None,
        needs_motion3d: false,
    };

    let scope = HeavyJobScope {
        local_epoch: Some(opened.grant.local_epoch),
        project_id: Some(&opened.project.id),
        run_id: opened.authority.run_id.as_deref(),
    };
    let captured = run_capture_jobs(
        &config,
        &state.jobs,
        Some(&state.derive),
        &job_id,
        scope,
        page,
        vec![CaptureJobItem::Frames {
            times: clamped_times.clone(),
            out_dir_rel: "frames".to_owned(),
            max_width: Some(parsed.width),
        }],
    )
    .await?;

    if captured.frames.len() != labels.len() {
        return Err(host_errors::unavailable().into());
    }
    // The frame files are removed with `captured`, so the sheet is built while it is alive.
    let labeled: Vec<_> = captured.frames.iter().cloned().zip(labels).collect();
    let sheet = build_contact_sheet_from_paths(&labeled, MAX_CONTACT_SHEET_JPEG_BYTES)
        .map_err(|_| ServiceError::new("unavailable", "Could not build contact sheet.", false))?;

    (opened.recheck)(deadline).await?;
    Ok(build_timeline_look_output(
        clamped_times,
        compiled.duration_f,
        sheet,
    ))
}
