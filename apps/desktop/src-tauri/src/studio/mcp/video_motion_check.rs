//! `video_motion_check` argument parsing, sample schedule, host compile, and heavy-job execution.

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
        contact_sheet::ContactSheet,
        helper::{resolve_helper_binary, HelperConfig},
        helper_call::{
            run_motion_check_job, CapturePageSpec, CheckFinding, HeavyJobScope, StagedAsset,
            MAX_CHECK_FINDINGS,
        },
    },
};

const MAX_AT_SAMPLES: usize = 6;
const MAX_CLIP_ID_BYTES: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct MotionCheckArgs {
    pub(super) clip: String,
    pub(super) at: Option<Vec<f64>>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct SampleSchedule {
    pub(super) progress: Vec<f64>,
    pub(super) times_s: Vec<f64>,
    pub(super) labels: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompiledCaptureReply {
    html: String,
    width: u32,
    height: u32,
    fps: u32,
    duration_f: u64,
    static_findings: Vec<Value>,
    assets: Vec<SourceAssetRef>,
    asset_keys: std::collections::BTreeMap<String, SourceAssetRef>,
}

#[derive(Deserialize)]
struct SourceAssetRef {
    hash: String,
    ext: String,
}

fn valid_timeline_clip_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= MAX_CLIP_ID_BYTES
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn parse_motion_check_args(
    args: &Map<String, Value>,
) -> Result<MotionCheckArgs, ServiceError> {
    let clip = args
        .get("clip")
        .and_then(Value::as_str)
        .filter(|s| valid_timeline_clip_id(s))
        .ok_or_else(host_errors::invalid)?
        .to_owned();

    let at = match args.get("at") {
        None => None,
        Some(Value::Array(items)) if !items.is_empty() && items.len() <= MAX_AT_SAMPLES => {
            let mut parsed = Vec::with_capacity(items.len());
            for item in items {
                let num = item.as_f64().ok_or_else(host_errors::invalid)?;
                if !num.is_finite() || !(0.0..=1.0).contains(&num) {
                    return Err(host_errors::invalid());
                }
                parsed.push(num);
            }
            Some(parsed)
        }
        Some(_) => return Err(host_errors::invalid()),
    };

    Ok(MotionCheckArgs { clip, at })
}

pub(super) fn build_sample_schedule(dur_f: u64, fps: u32, at: Option<&[f64]>) -> SampleSchedule {
    let safe_fps = f64::from(fps.max(1));
    let safe_dur_f = dur_f.max(1);
    let duration_s = safe_dur_f as f64 / safe_fps;
    let last_frame_s = (safe_dur_f.saturating_sub(1) as f64) / safe_fps;
    let last_progress = if safe_dur_f <= 1 {
        0.0
    } else {
        ((safe_dur_f - 1) as f64 / safe_dur_f as f64).clamp(0.0, 1.0)
    };

    let progress = match at {
        Some(explicit) if !explicit.is_empty() => explicit.to_vec(),
        _ if safe_dur_f <= 1 => vec![0.0],
        _ => vec![0.0, 0.33, 0.66, last_progress],
    };

    let mut times_s = Vec::with_capacity(progress.len());
    let mut labels = Vec::with_capacity(progress.len());
    for &p in &progress {
        let t = (p * duration_s).clamp(0.0, last_frame_s);
        let rounded_t = (t * 10_000.0).round() / 10_000.0;
        times_s.push(rounded_t);
        labels.push(format!("{t:.2}s ({:.0}%)", p * 100.0));
    }

    SampleSchedule {
        progress,
        times_s,
        labels,
    }
}

pub(super) fn build_motion_check_output(
    clip: &str,
    duration_f: u64,
    schedule: &SampleSchedule,
    static_findings: Vec<Value>,
    layout_findings: Vec<CheckFinding>,
    sheet: ContactSheet,
) -> Result<ToolOutput, ServiceError> {
    let mut findings =
        Vec::with_capacity((static_findings.len() + layout_findings.len()).min(MAX_CHECK_FINDINGS));
    for item in static_findings {
        if findings.len() >= MAX_CHECK_FINDINGS {
            break;
        }
        findings.push(item);
    }
    for lf in layout_findings {
        if findings.len() >= MAX_CHECK_FINDINGS {
            break;
        }
        if let Ok(val) = serde_json::to_value(lf) {
            findings.push(val);
        }
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&sheet.jpeg_bytes);
    Ok(ToolOutput {
        value: json!({
            "clip": clip,
            "duration_f": duration_f,
            "times": schedule.progress,
            "frame_times_s": schedule.times_s,
            "findings": findings,
        }),
        image: Some(ToolImage {
            mime_type: "image/jpeg".to_owned(),
            data: b64,
        }),
    })
}

pub(super) async fn run_motion_check(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_motion_check_args(args)?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;

    let host_reply = call_checked(
        state,
        &opened.project,
        "timeline.compile_capture",
        json!({
            "projectId": opened.project.id,
            "clipId": parsed.clip,
        }),
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(Failure::Late)?;

    let compiled: CompiledCaptureReply =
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

    let schedule = build_sample_schedule(compiled.duration_f, compiled.fps, parsed.at.as_deref());
    let job_id = format!("mcheck-{}", uuid::Uuid::new_v4());
    let page_spec = CapturePageSpec {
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
    let outcome = run_motion_check_job(
        &config,
        &state.jobs,
        Some(&state.derive),
        &job_id,
        scope,
        page_spec,
        &schedule.progress,
        &schedule.times_s,
        &schedule.labels,
    )
    .await?;

    (opened.recheck)(deadline).await?;
    Ok(build_motion_check_output(
        &parsed.clip,
        compiled.duration_f,
        &schedule,
        compiled.static_findings,
        outcome.findings,
        outcome.sheet,
    )?)
}
