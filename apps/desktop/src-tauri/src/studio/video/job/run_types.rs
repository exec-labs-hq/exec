//! Input models, dependency hooks, panic-catching future, and `<= 4/s` event throttler for export jobs.
use std::collections::BTreeMap;
use std::future::Future;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::precheck::SystemProbe;
use super::registry::{ExportEventPayload, ExportJobError, HeavyJobGuard, JobSnapshot};
use super::state::{now_ms, JobErrorCode, JobState};
use crate::studio::video::derive::LazyDeriveWorker;
use crate::studio::video::helper::HelperConfig;

pub const MIN_PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceRefInput {
    pub hash: String,
    pub ext: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionSpanInput {
    pub index: usize,
    pub start_f: u64,
    pub end_f: u64,
    pub opaque: bool,
    #[serde(default)]
    pub clip_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePageInput {
    pub html: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub assets: Vec<SourceRefInput>,
    #[serde(default)]
    pub asset_keys: BTreeMap<String, SourceRefInput>,
    #[serde(skip)]
    pub vendor_dir_override: Option<PathBuf>,
    #[serde(default)]
    pub needs_motion3d: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClipLabelInput {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub hash: Option<String>,
    #[serde(default)]
    pub ext: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RevealMetaInput {
    pub thread_id: String,
    pub local_epoch: u64,
    pub account_epoch: u64,
}

#[derive(Clone, Debug)]
pub struct ExportJobRequest {
    pub job_id: String,
    pub project_id: String,
    pub project_title: String,
    pub custom_name: Option<String>,
    pub requested_folder: Option<PathBuf>,
    pub default_downloads_dir: Option<PathBuf>,
    pub timestamp_override: Option<String>,
    pub plan_hash: String,
    pub est_bytes: u64,
    pub spec: Value,
    pub motion_spans: Vec<MotionSpanInput>,
    pub capture_page: Option<CapturePageInput>,
    pub clips: Vec<ClipLabelInput>,
    pub media: Vec<SourceRefInput>,
    pub reveal_meta: Option<RevealMetaInput>,
}

pub type ExportCompletionFuture =
    Pin<Box<dyn Future<Output = Result<String, ServiceError>> + Send>>;
pub type ExportCompletionHook = Arc<dyn Fn(PathBuf) -> ExportCompletionFuture + Send + Sync>;
pub type SourcePathResolver =
    Arc<dyn Fn(&str, &str) -> Result<PathBuf, ServiceError> + Send + Sync>;
pub type ExportEventSink = Arc<dyn Fn(ExportEventPayload) + Send + Sync>;

pub struct ExportRunDeps {
    pub config: HelperConfig,
    pub derive: Option<Arc<LazyDeriveWorker>>,
    pub probe: Arc<dyn SystemProbe>,
    pub resolve_source: SourcePathResolver,
    pub on_complete: ExportCompletionHook,
    pub on_event: ExportEventSink,
}

pub(super) struct CatchUnwindFuture<F>(pub(super) Pin<Box<F>>);

impl<F: Future> Future for CatchUnwindFuture<F> {
    type Output = Result<F::Output, Box<dyn std::any::Any + Send + 'static>>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let inner = self.0.as_mut();
        match catch_unwind(AssertUnwindSafe(|| inner.poll(cx))) {
            Ok(Poll::Ready(val)) => Poll::Ready(Ok(val)),
            Ok(Poll::Pending) => Poll::Pending,
            Err(payload) => Poll::Ready(Err(payload)),
        }
    }
}

struct ThrottleState {
    last_state: Option<JobState>,
    last_pct: u8,
    last_progress_at: Option<Instant>,
}

pub(super) struct ThrottledExportEmitter {
    job_id: String,
    sink: ExportEventSink,
    inner: Mutex<ThrottleState>,
}

impl ThrottledExportEmitter {
    pub(super) fn new(job_id: String, sink: ExportEventSink) -> Self {
        Self {
            job_id,
            sink,
            inner: Mutex::new(ThrottleState {
                last_state: None,
                last_pct: 0,
                last_progress_at: None,
            }),
        }
    }

    pub(super) fn emit_state(&self, guard: &HeavyJobGuard, state: JobState) {
        let pct = guard.snapshot().map_or(0, |s| s.pct);
        {
            let mut st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            st.last_state = Some(state);
            st.last_pct = pct;
        }
        (self.sink)(ExportEventPayload {
            job_id: self.job_id.clone(),
            project_id: None,
            state: state.wire_name(),
            pct,
            error: None,
            output: None,
        });
    }

    pub(super) fn emit_progress(&self, guard: &HeavyJobGuard, pct: u8) {
        let applied = guard.set_progress(pct);
        let state = guard.state();
        if state.is_terminal() || state == JobState::Cancelling {
            return;
        }
        let now = Instant::now();
        let should_emit = {
            let mut st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let time_ok = st
                .last_progress_at
                .is_none_or(|prev| now.duration_since(prev) >= MIN_PROGRESS_EMIT_INTERVAL);
            if applied > st.last_pct && time_ok {
                st.last_pct = applied;
                st.last_state = Some(state);
                st.last_progress_at = Some(now);
                true
            } else {
                false
            }
        };
        if should_emit {
            (self.sink)(ExportEventPayload {
                job_id: self.job_id.clone(),
                project_id: None,
                state: state.wire_name(),
                pct: applied,
                error: None,
                output: None,
            });
        }
    }

    pub(super) fn emit_snapshot(&self, payload: ExportEventPayload) {
        (self.sink)(payload);
    }

    pub(super) fn finish_cancelled(&self, guard: &HeavyJobGuard) -> JobSnapshot {
        let snap = guard
            .finish_detailed(JobState::Cancelled, None, None, None)
            .unwrap_or_else(|_| JobSnapshot {
                job_id: guard.job_id().to_owned(),
                state: JobState::Cancelled,
                pct: 0,
                started_at_ms: now_ms(),
                error: None,
                output: None,
            });
        self.emit_snapshot(snap.to_event_payload());
        snap
    }

    pub(super) fn finish_failed(
        &self,
        guard: &HeavyJobGuard,
        code: JobErrorCode,
        message: String,
        stderr_tail: Option<String>,
    ) -> JobSnapshot {
        let err = ExportJobError {
            code,
            message,
            stderr_tail: stderr_tail.filter(|s| !s.is_empty()),
        };
        let snap = guard
            .finish_detailed(JobState::Failed(code), Some(err.clone()), None, None)
            .unwrap_or_else(|_| JobSnapshot {
                job_id: guard.job_id().to_owned(),
                state: JobState::Failed(code),
                pct: 0,
                started_at_ms: now_ms(),
                error: Some(err),
                output: None,
            });
        self.emit_snapshot(snap.to_event_payload());
        snap
    }

    pub(super) fn finish_internal(&self, guard: &HeavyJobGuard) -> JobSnapshot {
        let c = JobErrorCode::Internal;
        self.finish_failed(guard, c, c.user_message().to_owned(), None)
    }
}
