//! The existing once-only scan job retains its permit, result and private numeric observation.
use std::sync::{Arc, Mutex};
use std::time::Duration;
#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use tokio::sync::Notify;

use super::{scan, FontCatalog, ScannedFonts};
use crate::studio::{deadline::Deadline, host::errors, project_access::FontObservation};

pub(super) struct ScanJob {
    pub(super) result: Mutex<Option<Result<ScanResult, ServiceError>>>,
    pub(super) finished: Notify,
}
#[derive(Clone)]
pub(super) struct ScanResult {
    pub(super) fonts: Arc<ScannedFonts>,
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    pub(super) scan: Option<Arc<FontScan>>,
}
impl ScanResult {
    pub(super) fn unobserved(fonts: Arc<ScannedFonts>) -> Self {
        Self {
            fonts,
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            scan: None,
        }
    }
}

impl FontCatalog {
    /// Starts the once-per-process scan without waiting, so the first project open finds it done.
    /// Uses `get`, so the permit, single owner and cached result rules are unchanged; if no I/O
    /// permit is free nothing starts and the first open scans as before.
    pub(crate) fn warm(self: &Arc<Self>, io: Arc<tokio::sync::Semaphore>) {
        let catalog = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = catalog
                .get(Deadline::command(), io, &mut FontObservation::inert())
                .await;
        });
    }

    pub(super) async fn get(
        &self,
        deadline: Deadline,
        io: Arc<tokio::sync::Semaphore>,
        observation: &mut FontObservation,
    ) -> Result<Arc<ScannedFonts>, ServiceError> {
        #[cfg(not(all(target_os = "macos", any(test, feature = "isolated-release-qa"))))]
        let _ = observation;
        let permit = if self.scan_job.get().is_none() {
            Some(io.try_acquire_owned().map_err(|_| errors::busy())?)
        } else {
            None
        };
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        let mut job_reuse = true;
        let job = self.scan_job.get_or_init(|| {
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            {
                job_reuse = false;
            }
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            let queued = observation.scan_enabled().then(Instant::now);
            let job = Arc::new(ScanJob {
                result: Mutex::new(None),
                finished: Notify::new(),
            });
            let owner = job.clone();
            let directory = self.cache_dir.clone();
            tauri::async_runtime::spawn(async move {
                let result = tauri::async_runtime::spawn_blocking(move || {
                    let _permit = permit;
                    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
                    if let Some(queued) = queued {
                        return scan_observed(queued, || scan::scan(&directory));
                    }
                    scan::scan(&directory).map(|fonts| ScanResult::unobserved(Arc::new(fonts)))
                })
                .await
                .map_err(|_| errors::unavailable())
                .and_then(|result| result);
                *owner
                    .result
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = Some(result);
                owner.finished.notify_waiters();
            });
            job
        });
        let wait = async {
            loop {
                let notified = job.finished.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if let Some(result) = job
                    .result
                    .lock()
                    .map_err(|_| errors::unavailable())?
                    .clone()
                {
                    return result.map(|result| {
                        #[cfg(all(
                            target_os = "macos",
                            any(test, feature = "isolated-release-qa")
                        ))]
                        observation.scan_finished(
                            result.scan.as_ref().map(|scan| scan.for_get(job_reuse)),
                        );
                        result.fonts
                    });
                }
                notified.await;
            }
        };
        tokio::time::timeout(deadline.remaining(Duration::from_secs(30))?, wait)
            .await
            .map_err(|_| errors::timeout())?
    }
}

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FontScan {
    job_reuse: bool,
    queue_ms: f64,
    wall_ms: f64,
    thread_cpu_ms: Option<f64>,
    phases: serde_json::Value,
}
#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
impl FontScan {
    fn from_times(
        queued: Instant,
        started: Instant,
        ended: Instant,
        cpu: Option<u64>,
        phases: serde_json::Value,
    ) -> Option<Self> {
        let queue_ms = started.checked_duration_since(queued)?.as_secs_f64() * 1000.0;
        let wall_ms = ended.checked_duration_since(started)?.as_secs_f64() * 1000.0;
        if !queue_ms.is_finite() || !wall_ms.is_finite() {
            return None;
        }
        Some(Self {
            job_reuse: false,
            queue_ms,
            wall_ms,
            thread_cpu_ms: cpu.map(|cpu| cpu as f64 / 1_000_000.0),
            phases,
        })
    }
    fn for_get(&self, job_reuse: bool) -> Self {
        Self {
            job_reuse,
            ..self.clone()
        }
    }
}

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
pub(super) fn scan_observed(
    queued: Instant,
    operation: impl FnOnce() -> Result<ScannedFonts, ServiceError>,
) -> Result<ScanResult, ServiceError> {
    use super::scan_phase_observation::{observe_qa, thread_cpu_ns};
    let started = Instant::now();
    let cpu_started = thread_cpu_ns();
    let (result, phases) = observe_qa(operation);
    let ended = Instant::now();
    let cpu = thread_cpu_ns()
        .zip(cpu_started)
        .and_then(|(end, start)| end.checked_sub(start));
    let scan = phases
        .and_then(|phases| phases.try_json())
        .and_then(|phases| FontScan::from_times(queued, started, ended, cpu, phases));
    result.map(|fonts| ScanResult {
        fonts: Arc::new(fonts),
        scan: scan.map(Arc::new),
    })
}

#[cfg(all(test, target_os = "macos"))]
#[path = "scan_job_tests.rs"]
mod tests;
