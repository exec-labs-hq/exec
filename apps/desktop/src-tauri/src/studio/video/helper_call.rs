//! Heavy-job caller for `exec-media check` and `exec-media capture` (`14` s5, `08` s4).

#[path = "helper_call_types.rs"]
mod types;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::contact_sheet::{build_contact_sheet_from_paths, MAX_CONTACT_SHEET_JPEG_BYTES};
use super::derive::LazyDeriveWorker;
use super::helper::{run_helper_in_dir, HelperConfig, HelperMode};
use super::helper_fs::JobDirGuard;
use super::helper_stage::stage_capture_page;
use super::job::registry::JobRegistry;
use super::job::state::{JobErrorCode, JobState};

use types::{
    complete_guard, encode_capture_jobs, map_helper_failure, map_registry_error,
    verify_frame_under_dir, DerivePauseGuard,
};
pub use types::{
    CaptureJobItem, CapturePageSpec, CheckFinding, MotionCheckOutcome, OverlayOutput, StagedAsset,
    BUSY_RENDER_MESSAGE, MAX_CHECK_FINDINGS,
};

#[allow(clippy::too_many_arguments)]
pub async fn run_motion_check_job(
    config: &HelperConfig,
    registry: &Arc<JobRegistry>,
    derive: Option<&LazyDeriveWorker>,
    job_id: &str,
    page: CapturePageSpec,
    progress_times: &[f64],
    frame_times_s: &[f64],
    frame_labels: &[String],
) -> Result<MotionCheckOutcome, ServiceError> {
    if progress_times.is_empty()
        || frame_times_s.is_empty()
        || frame_times_s.len() > 6
        || frame_times_s.len() != frame_labels.len()
    {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Motion check sample times are invalid.",
            false,
        ));
    }
    let guard = registry.start_heavy(job_id).map_err(map_registry_error)?;
    let _pause = DerivePauseGuard::acquire(derive);
    let _ = guard.transition(JobState::Preparing);

    let job_dir = JobDirGuard::create(&config.app_data_dir, job_id).map_err(|_| {
        let _ = guard.transition(JobState::Failed(JobErrorCode::Internal));
        ServiceError::new("unavailable", "Could not create job workspace.", false)
    })?;
    let staged = stage_capture_page(&job_dir, &page)?;
    let frames_dir = staged.canon_job_dir.join("frames");
    fs::create_dir_all(&frames_dir).map_err(|_| {
        ServiceError::new("unavailable", "Could not create frames directory.", false)
    })?;

    let _ = guard.transition(JobState::Capturing);
    let check_req = json!({
        "v": 1,
        "mode": "check",
        "roots": staged.roots,
        "jobDir": staged.canon_job_dir.to_string_lossy(),
        "page": staged.page_dir.to_string_lossy(),
        "assets": staged.assets,
        "width": page.width,
        "height": page.height,
        "fps": page.fps,
        "times": progress_times,
    });
    let check_ok = match run_helper_in_dir(
        config,
        job_id,
        &job_dir,
        "check",
        HelperMode::Check,
        check_req,
        guard.cancel_token(),
        |_| {},
    )
    .await
    {
        Ok(res) => res,
        Err(err) => return Err(map_helper_failure(guard, err)),
    };

    let mut findings: Vec<CheckFinding> = check_ok
        .result
        .get("findings")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    findings.truncate(MAX_CHECK_FINDINGS);

    let mut capture_cfg = config.clone();
    capture_cfg.deadline_override = Some(
        config
            .deadline_override
            .unwrap_or_else(|| HelperMode::Check.default_deadline()),
    );
    let capture_req = json!({
        "v": 1,
        "mode": "capture",
        "roots": staged.roots,
        "jobDir": staged.canon_job_dir.to_string_lossy(),
        "outDir": frames_dir.to_string_lossy(),
        "page": staged.page_dir.to_string_lossy(),
        "assets": staged.assets,
        "width": page.width,
        "height": page.height,
        "fps": page.fps,
        "jobs": [{
            "kind": "frames",
            "times": frame_times_s,
            "outDir": frames_dir.to_string_lossy(),
            "maxWidth": 640,
        }],
    });
    let capture_ok = match run_helper_in_dir(
        &capture_cfg,
        job_id,
        &job_dir,
        "capture",
        HelperMode::Capture,
        capture_req,
        guard.cancel_token(),
        |_| {},
    )
    .await
    {
        Ok(res) => res,
        Err(err) => return Err(map_helper_failure(guard, err)),
    };

    let raw_frames: Vec<String> = capture_ok
        .result
        .get("frames")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    if raw_frames.len() != frame_times_s.len() {
        let _ = guard.finish(JobState::Failed(JobErrorCode::WebkitFailed));
        return Err(ServiceError::new(
            "unavailable",
            JobErrorCode::WebkitFailed.user_message(),
            true,
        ));
    }
    let mut labeled_paths = Vec::with_capacity(raw_frames.len());
    for (fp, label) in raw_frames.iter().zip(frame_labels.iter()) {
        labeled_paths.push((
            verify_frame_under_dir(Path::new(fp), &frames_dir)?,
            label.clone(),
        ));
    }
    let sheet = build_contact_sheet_from_paths(&labeled_paths, MAX_CONTACT_SHEET_JPEG_BYTES)
        .map_err(|_| ServiceError::new("unavailable", "Could not build contact sheet.", false))?;

    complete_guard(guard);
    Ok(MotionCheckOutcome {
        findings,
        sheet,
        frame_times_s: frame_times_s.to_vec(),
    })
}

pub async fn run_capture_jobs(
    config: &HelperConfig,
    registry: &Arc<JobRegistry>,
    derive: Option<&LazyDeriveWorker>,
    job_id: &str,
    page: CapturePageSpec,
    jobs: Vec<CaptureJobItem>,
) -> Result<(Vec<PathBuf>, Vec<OverlayOutput>), ServiceError> {
    if jobs.is_empty() {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Capture job list cannot be empty.",
            false,
        ));
    }
    let guard = registry.start_heavy(job_id).map_err(map_registry_error)?;
    let _pause = DerivePauseGuard::acquire(derive);
    let _ = guard.transition(JobState::Preparing);

    let job_dir = JobDirGuard::create(&config.app_data_dir, job_id)
        .map_err(|_| ServiceError::new("unavailable", "Could not create job workspace.", false))?;
    let staged = stage_capture_page(&job_dir, &page)?;
    let (wire_jobs, out_dir_opt) = encode_capture_jobs(&staged.canon_job_dir, &jobs)?;

    let _ = guard.transition(JobState::Capturing);
    let mut req = json!({
        "v": 1,
        "mode": "capture",
        "roots": staged.roots,
        "jobDir": staged.canon_job_dir.to_string_lossy(),
        "page": staged.page_dir.to_string_lossy(),
        "assets": staged.assets,
        "width": page.width,
        "height": page.height,
        "fps": page.fps,
        "jobs": wire_jobs,
    });
    if let Some(out_dir) = out_dir_opt {
        req["outDir"] = json!(out_dir);
    }

    let res = match run_helper_in_dir(
        config,
        job_id,
        &job_dir,
        "capture",
        HelperMode::Capture,
        req,
        guard.cancel_token(),
        |_| {},
    )
    .await
    {
        Ok(ok) => ok,
        Err(err) => return Err(map_helper_failure(guard, err)),
    };

    let frames: Vec<PathBuf> = res
        .result
        .get("frames")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
        .unwrap_or_default()
        .into_iter()
        .map(PathBuf::from)
        .collect();
    let overlays: Vec<OverlayOutput> = res
        .result
        .get("overlays")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    complete_guard(guard);
    Ok((frames, overlays))
}
