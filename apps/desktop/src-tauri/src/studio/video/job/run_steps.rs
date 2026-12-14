//! Per-phase `exec-media` step runners (`capture` and `export`) and error mapping for export jobs.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::registry::HeavyJobGuard;
use super::run_types::{
    CapturePageInput, ClipLabelInput, ExportJobRequest, ExportRunDeps, ThrottledExportEmitter,
};
use super::state::{corrupt_media_message, JobErrorCode, JobState};
use crate::studio::video::helper::{
    run_helper_in_dir, HelperConfig, HelperError, HelperMode, HelperSuccess,
};
use crate::studio::video::helper_call::{CapturePageSpec, StagedAsset};
use crate::studio::video::helper_fs::JobDirGuard;
use crate::studio::video::helper_stage::stage_capture_page;

pub(super) enum StepAbort {
    Cancelled,
    Failed(JobErrorCode, String, Option<String>),
}

/// Fixed-vocabulary description of how the helper ended, kept when it wrote nothing to stderr (no paths, no free text).
fn helper_end_label(err: &HelperError) -> String {
    match err {
        HelperError::StdoutLineLimitExceeded { .. } => "stdout_line_limit".to_owned(),
        HelperError::InvalidResult { .. } => "invalid_result".to_owned(),
        HelperError::ProcessFailed { exit_code, .. } => {
            format!("process_failed exit={exit_code:?}")
        }
        _ => "other".to_owned(),
    }
}

pub(super) fn map_helper_err(
    err: HelperError,
    clips: &[ClipLabelInput],
    was_capture: bool,
) -> StepAbort {
    let label = helper_end_label(&err);
    match err {
        HelperError::Cancelled { .. } => StepAbort::Cancelled,
        HelperError::DeadlineExceeded { stderr_tail, .. } => StepAbort::Failed(
            JobErrorCode::Timeout,
            JobErrorCode::Timeout.user_message().to_owned(),
            Some(stderr_tail),
        ),
        HelperError::HelperReported {
            code,
            message,
            exit_code,
            stderr_tail,
        } => {
            let job_code = JobErrorCode::from_helper_code(&code);
            let step = if job_code == JobErrorCode::WebkitFailed {
                format!(" step={}", super::webkit_step::webkit_step_tag(&message))
            } else {
                String::new()
            };
            let stderr_tail = if stderr_tail.trim_end().is_empty() {
                format!("helper_reported code={code} exit={exit_code:?}{step}")
            } else {
                format!(
                    "{}\nhelper_reported code={code} exit={exit_code:?}{step}",
                    stderr_tail.trim_end()
                )
            };
            let user_msg = if job_code == JobErrorCode::CorruptMedia {
                clips
                    .iter()
                    .find(|c| message.contains(&format!("'{}'", c.id)) || message.contains(&c.id))
                    .map_or_else(
                        || JobErrorCode::CorruptMedia.user_message().to_owned(),
                        |c| corrupt_media_message(&c.name),
                    )
            } else {
                job_code.user_message().to_owned()
            };
            StepAbort::Failed(job_code, user_msg, Some(stderr_tail))
        }
        HelperError::StdoutLineLimitExceeded { stderr_tail, .. }
        | HelperError::InvalidResult { stderr_tail, .. }
        | HelperError::ProcessFailed { stderr_tail, .. } => {
            let stderr_tail = if stderr_tail.is_empty() {
                format!("helper_ended {label}")
            } else {
                stderr_tail
            };
            let code = if was_capture {
                JobErrorCode::WebkitFailed
            } else {
                JobErrorCode::ExportFailed
            };
            StepAbort::Failed(code, code.user_message().to_owned(), Some(stderr_tail))
        }
        HelperError::Unavailable(_) | HelperError::Io(_) | HelperError::InvalidJobId => {
            let code = JobErrorCode::Internal;
            StepAbort::Failed(code, code.user_message().to_owned(), None)
        }
    }
}

fn build_capture_page_spec(
    page: &CapturePageInput,
    resolved: &BTreeMap<String, PathBuf>,
) -> Result<CapturePageSpec, StepAbort> {
    let mut staged_assets = Vec::new();
    for src in &page.assets {
        let key = format!("{}.{}", src.hash, src.ext);
        let path = resolved.get(&key).cloned().ok_or_else(|| {
            StepAbort::Failed(
                JobErrorCode::CorruptMedia,
                corrupt_media_message(&src.hash),
                None,
            )
        })?;
        staged_assets.push(StagedAsset {
            key: format!("assets/{key}"),
            path: path.clone(),
        });
        staged_assets.push(StagedAsset {
            key: src.hash.clone(),
            path,
        });
    }
    for (asset_key, src) in &page.asset_keys {
        let key = format!("{}.{}", src.hash, src.ext);
        if let Some(path) = resolved.get(&key) {
            staged_assets.push(StagedAsset {
                key: asset_key.clone(),
                path: path.clone(),
            });
        }
    }
    Ok(CapturePageSpec {
        html: page.html.clone(),
        width: page.width,
        height: page.height,
        fps: page.fps,
        assets: staged_assets,
        vendor_dir_override: page.vendor_dir_override.clone(),
        needs_motion3d: page.needs_motion3d,
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_single_capture(
    config: &HelperConfig,
    job_id: &str,
    job_dir: &JobDirGuard,
    span_idx: usize,
    cap_req: Value,
    guard: &Arc<HeavyJobGuard>,
    emitter: &Arc<ThrottledExportEmitter>,
    done_before_f: u64,
    span_f: u64,
    total_motion_f: u64,
) -> Result<HelperSuccess, HelperError> {
    let cancel = guard.cancel_token();
    let (guard_cb, emitter_cb) = (guard.clone(), emitter.clone());
    run_helper_in_dir(
        config,
        job_id,
        job_dir,
        &format!("cap-{span_idx}"),
        HelperMode::Capture,
        cap_req,
        cancel,
        move |prog| {
            let span_done = span_f.saturating_mul(u64::from(prog.pct.min(100))) / 100;
            let total_done = done_before_f.saturating_add(span_done);
            let mapped = (total_done.saturating_mul(40) / total_motion_f.max(1)).min(40) as u8;
            emitter_cb.emit_progress(&guard_cb, mapped);
        },
    )
    .await
}

pub(super) async fn run_motion_captures(
    req: &ExportJobRequest,
    deps: &ExportRunDeps,
    job_dir: &JobDirGuard,
    canon_job_dir: &Path,
    resolved_sources: &BTreeMap<String, PathBuf>,
    guard: &Arc<HeavyJobGuard>,
    emitter: &Arc<ThrottledExportEmitter>,
) -> Result<(), StepAbort> {
    let cancel = guard.cancel_token();
    let _ = guard.transition(JobState::Capturing);
    emitter.emit_state(guard, JobState::Capturing);
    deps.probe.before_phase(JobState::Capturing);
    if cancel.is_cancelled() {
        return Err(StepAbort::Cancelled);
    }
    let Some(ref page_in) = req.capture_page else {
        let c = JobErrorCode::InvalidRequest;
        return Err(StepAbort::Failed(c, c.user_message().to_owned(), None));
    };
    let page_spec = build_capture_page_spec(page_in, resolved_sources)?;
    let staged = stage_capture_page(job_dir, &page_spec).map_err(|e| {
        // Both fields are fixed vocabulary, never user content, so they are safe to keep.
        tracing::warn!(target: "studio-video", code = %e.code, "capture page staging failed");
        let c = JobErrorCode::WebkitFailed;
        let tail = format!("stage_capture_page: {} ({})", e.code, e.message);
        StepAbort::Failed(c, c.user_message().to_owned(), Some(tail))
    })?;
    let total_motion_f: u64 = req
        .motion_spans
        .iter()
        .map(|s| s.end_f.saturating_sub(s.start_f))
        .sum::<u64>()
        .max(1);
    let mut completed_f = 0_u64;
    for (idx, span) in req.motion_spans.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(StepAbort::Cancelled);
        }
        let out_ov = canon_job_dir.join(format!("ov{idx}.mov"));
        let span_f = span.end_f.saturating_sub(span.start_f);
        let cap_req = json!({
            "v": 1, "mode": "capture", "roots": staged.roots,
            "jobDir": staged.canon_job_dir.to_string_lossy(),
            "outDir": staged.canon_job_dir.to_string_lossy(),
            "page": staged.page_dir.to_string_lossy(), "assets": staged.assets,
            "width": page_spec.width, "height": page_spec.height, "fps": page_spec.fps,
            "jobs": [{
                "kind": "overlay",
                "startF": span.start_f,
                "endF": span.end_f,
                "opaque": span.opaque,
                "out": out_ov.to_string_lossy(),
                "clipIds": span.clip_ids,
            }],
        });
        run_single_capture(
            &deps.config,
            &req.job_id,
            job_dir,
            idx,
            cap_req,
            guard,
            emitter,
            completed_f,
            span_f,
            total_motion_f,
        )
        .await
        .map_err(|err| map_helper_err(err, &req.clips, true))?;
        completed_f = completed_f.saturating_add(span_f);
    }
    Ok(())
}

pub(super) async fn run_export_step(
    deps: &ExportRunDeps,
    job_id: &str,
    job_dir: &JobDirGuard,
    rewritten_spec: Value,
    guard: &Arc<HeavyJobGuard>,
    emitter: &Arc<ThrottledExportEmitter>,
    base_pct: u8,
) -> Result<HelperSuccess, HelperError> {
    let cancel = guard.cancel_token();
    let (guard_cb, emitter_cb, probe_cb) = (guard.clone(), emitter.clone(), deps.probe.clone());
    let entered_verify = Arc::new(AtomicBool::new(false));
    run_helper_in_dir(
        &deps.config,
        job_id,
        job_dir,
        "export",
        HelperMode::Export,
        rewritten_spec,
        cancel,
        move |prog| {
            if prog.phase == "verify" {
                if !entered_verify.swap(true, Ordering::AcqRel)
                    && guard_cb.transition(JobState::Verifying).is_ok()
                {
                    guard_cb.set_progress(99);
                    emitter_cb.emit_state(&guard_cb, JobState::Verifying);
                    probe_cb.before_phase(JobState::Verifying);
                } else {
                    emitter_cb.emit_progress(&guard_cb, 99);
                }
                return;
            }
            let span = 98_u64.saturating_sub(u64::from(base_pct));
            let mapped = (u64::from(base_pct)
                + u64::from(prog.pct.min(99)).saturating_mul(span) / 99)
                .min(98) as u8;
            emitter_cb.emit_progress(&guard_cb, mapped);
        },
    )
    .await
}
