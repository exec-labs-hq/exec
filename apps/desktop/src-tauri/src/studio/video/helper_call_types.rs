//! Types, guards, and error mapping for `exec-media check` and `exec-media capture`.

use std::fs;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::contact_sheet::ContactSheet;
use super::super::derive::LazyDeriveWorker;
use super::super::helper::HelperError;
use super::super::job::registry::{HeavyJobGuard, RegistryError};
use super::super::job::state::{JobErrorCode, JobState};

pub const BUSY_RENDER_MESSAGE: &str = "Another render is running. Wait for it or cancel it.";
pub const MAX_CHECK_FINDINGS: usize = 50;

#[derive(Clone, Copy, Debug, Default)]
pub struct HeavyJobScope<'a> {
    pub local_epoch: Option<u64>,
    pub project_id: Option<&'a str>,
    pub run_id: Option<&'a str>,
}

impl HeavyJobScope<'_> {
    pub const UNSCOPED: Self = Self {
        local_epoch: None,
        project_id: None,
        run_id: None,
    };
}

#[derive(Clone, Debug)]
pub struct StagedAsset {
    pub key: String,
    pub path: PathBuf,
}

#[derive(Clone, Debug)]
pub struct CapturePageSpec {
    pub html: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub assets: Vec<StagedAsset>,
    pub vendor_dir_override: Option<PathBuf>,
    /// Set by the compiler when the page carries a 3D scene; never inferred from page text.
    pub needs_motion3d: bool,
}

#[derive(Clone, Debug)]
pub enum CaptureJobItem {
    Frames {
        times: Vec<f64>,
        out_dir_rel: String,
        max_width: Option<u32>,
    },
    Overlay {
        start_f: u64,
        end_f: u64,
        opaque: bool,
        out_path: PathBuf,
        force_pro_res: Option<bool>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayOutput {
    pub file: PathBuf,
    pub start_f: u64,
    pub end_f: u64,
    pub codec: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CheckFinding {
    pub level: String,
    pub code: String,
    pub time: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct MotionCheckOutcome {
    pub findings: Vec<CheckFinding>,
    pub sheet: ContactSheet,
    pub frame_times_s: Vec<f64>,
}

pub(super) struct DerivePauseGuard<'a>(Option<&'a LazyDeriveWorker>);
impl<'a> DerivePauseGuard<'a> {
    pub(super) fn acquire(derive: Option<&'a LazyDeriveWorker>) -> Self {
        if let Some(worker) = derive {
            worker.pause();
        }
        Self(derive)
    }
}
impl Drop for DerivePauseGuard<'_> {
    fn drop(&mut self) {
        if let Some(worker) = self.0 {
            worker.resume();
        }
    }
}

pub(super) fn map_registry_error(err: RegistryError) -> ServiceError {
    match err {
        RegistryError::Busy => ServiceError::new("busy", BUSY_RENDER_MESSAGE, true),
        other => other.to_service_error(),
    }
}

pub(super) fn map_helper_failure(guard: HeavyJobGuard, err: HelperError) -> ServiceError {
    let (terminal, svc) = match err {
        HelperError::Cancelled { .. } => (
            if guard.state() == JobState::Cancelling {
                JobState::Cancelled
            } else {
                JobState::Failed(JobErrorCode::Cancelled)
            },
            ServiceError::new("cancelled", JobErrorCode::Cancelled.user_message(), false),
        ),
        HelperError::DeadlineExceeded { .. } => (
            JobState::Failed(JobErrorCode::Timeout),
            ServiceError::new("timeout", JobErrorCode::Timeout.user_message(), true),
        ),
        HelperError::Unavailable(_) => (
            JobState::Failed(JobErrorCode::Internal),
            ServiceError::new(
                "engine_unavailable",
                "Media processing is unavailable in this build.",
                false,
            ),
        ),
        HelperError::HelperReported { code, .. } => {
            let job_code = JobErrorCode::from_helper_code(&code);
            let svc_code = match job_code {
                JobErrorCode::Busy => "busy",
                JobErrorCode::InvalidRequest => "invalid_request",
                JobErrorCode::PathDenied => "not_allowed",
                JobErrorCode::NotEnoughMemory => "not_enough_memory",
                JobErrorCode::Cancelled => "cancelled",
                JobErrorCode::Timeout => "timeout",
                _ => "unavailable",
            };
            (
                JobState::Failed(job_code),
                ServiceError::new(svc_code, job_code.user_message(), svc_code == "busy"),
            )
        }
        _ => (
            JobState::Failed(JobErrorCode::WebkitFailed),
            ServiceError::new(
                "unavailable",
                JobErrorCode::WebkitFailed.user_message(),
                true,
            ),
        ),
    };
    let _ = guard.finish(terminal);
    svc
}

pub(super) fn complete_guard(guard: HeavyJobGuard) {
    for step in [JobState::Encoding, JobState::Verifying, JobState::Saving] {
        let _ = guard.transition(step);
    }
    let _ = guard.finish(JobState::Done);
}

pub(super) fn verify_frame_under_dir(
    frame_path: &Path,
    expected_dir: &Path,
) -> Result<PathBuf, ServiceError> {
    let canon = frame_path.canonicalize().map_err(|_| {
        ServiceError::new("unavailable", "Captured frame could not be read.", false)
    })?;
    if !canon.starts_with(expected_dir) {
        return Err(ServiceError::new(
            "not_allowed",
            "Captured frame escaped job directory.",
            false,
        ));
    }
    Ok(canon)
}

pub(super) fn encode_capture_jobs(
    canon_job_dir: &Path,
    jobs: &[CaptureJobItem],
) -> Result<(Vec<Value>, Option<String>), ServiceError> {
    let mut out_dir_opt: Option<String> = None;
    let mut wire_jobs: Vec<Value> = Vec::with_capacity(jobs.len());
    for item in jobs {
        match item {
            CaptureJobItem::Frames {
                times,
                out_dir_rel,
                max_width,
            } => {
                let target_dir = canon_job_dir.join(out_dir_rel);
                fs::create_dir_all(&target_dir).map_err(|_| {
                    ServiceError::new("unavailable", "Could not create frames directory.", false)
                })?;
                let mut entry = json!({
                    "kind": "frames",
                    "times": times,
                    "outDir": target_dir.to_string_lossy(),
                });
                if let Some(mw) = max_width {
                    entry["maxWidth"] = json!(mw);
                }
                wire_jobs.push(entry);
            }
            CaptureJobItem::Overlay {
                start_f,
                end_f,
                opaque,
                out_path,
                force_pro_res,
            } => {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent).map_err(|_| {
                        ServiceError::new(
                            "unavailable",
                            "Could not create overlay directory.",
                            false,
                        )
                    })?;
                    if let Ok(canon_parent) = parent.canonicalize() {
                        out_dir_opt = Some(canon_parent.to_string_lossy().into_owned());
                    }
                }
                let mut entry = json!({
                    "kind": "overlay",
                    "startF": start_f,
                    "endF": end_f,
                    "opaque": opaque,
                    "out": out_path.to_string_lossy(),
                });
                if let Some(fp) = force_pro_res {
                    entry["forceProRes"] = json!(fp);
                }
                wire_jobs.push(entry);
            }
        }
    }
    Ok((wire_jobs, out_dir_opt))
}
