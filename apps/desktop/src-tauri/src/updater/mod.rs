//! Native macOS in-app update coordinator, state machine, and Tauri shell commands.

mod bundle_swap;
mod installability;
mod installer;
#[cfg(test)]
mod intel_manifest_tests;
mod manifest;
pub(crate) mod pipeline;
#[cfg(test)]
mod tests;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};

use installability::detect_installability;
use installer::{build_http_client, InstallCancel};
use manifest::*;

pub const EV_APP_UPDATE_STATUS: &str = "app:update-status";
const MSG_NET: &str =
    "Exec could not reach the update server. Check your internet connection and try again.";
const MSG_BAD: &str = "Exec received an invalid update response. Try again in a few minutes.";
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppUpdatePhase {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Verifying,
    Installing,
    Restarting,
    Unconfigured,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallBlockReason {
    NotAppBundle,
    MountedDmg,
    Translocated,
    ReadOnlyLocation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableAppUpdate {
    pub version: String,
    pub pub_date: Option<String>,
    pub notes: Option<String>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateFailure {
    pub message: String,
    pub retryable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateSnapshot {
    pub current_version: String,
    pub phase: AppUpdatePhase,
    pub available: Option<AvailableAppUpdate>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub can_install_in_place: bool,
    pub install_block_reason: Option<InstallBlockReason>,
    pub checked_at_ms: Option<i64>,
    pub failure: Option<AppUpdateFailure>,
}

pub(super) struct CoordinatorState {
    pub(super) snap: AppUpdateSnapshot,
    pub(super) verified: Option<VerifiedUpdate>,
    pub(super) epoch: u64,
    pub(super) cancel: Option<Arc<InstallCancel>>,
}

impl CoordinatorState {
    pub(super) fn busy(&self) -> bool {
        use AppUpdatePhase::*;
        matches!(
            self.snap.phase,
            Downloading | Verifying | Installing | Restarting
        )
    }

    fn clear(&mut self, phase: AppUpdatePhase) {
        self.snap.phase = phase;
        self.snap.available = None;
        self.verified = None;
        self.snap.total_bytes = None;
        self.snap.downloaded_bytes = 0;
        self.snap.failure = None;
    }
}

pub struct UpdateCoordinator {
    state: Mutex<CoordinatorState>,
    check_gate: tokio::sync::Mutex<()>,
    completed_checks: AtomicU64,
}

impl UpdateCoordinator {
    pub fn new(current_version: String) -> Arc<Self> {
        let i = detect_installability();
        let snap = AppUpdateSnapshot {
            current_version,
            phase: AppUpdatePhase::Idle,
            available: None,
            downloaded_bytes: 0,
            total_bytes: None,
            can_install_in_place: i.can_install_in_place,
            install_block_reason: i.block_reason,
            checked_at_ms: None,
            failure: None,
        };
        let state = Mutex::new(CoordinatorState {
            snap,
            verified: None,
            epoch: 0,
            cancel: None,
        });
        Arc::new(Self {
            state,
            check_gate: tokio::sync::Mutex::new(()),
            completed_checks: AtomicU64::new(0),
        })
    }

    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, CoordinatorState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn status_snapshot(&self) -> AppUpdateSnapshot {
        let i = detect_installability();
        let mut g = self.lock();
        if g.snap.phase != AppUpdatePhase::Restarting {
            g.snap.can_install_in_place = i.can_install_in_place;
            g.snap.install_block_reason = i.block_reason;
        }
        g.snap.clone()
    }

    pub(crate) async fn run_check<R: Runtime>(
        self: &Arc<Self>,
        app: Option<&AppHandle<R>>,
        feed_res: Result<Option<UpdateFeedConfig>, ManifestError>,
        plat: Option<&str>,
        loopback: bool,
    ) -> AppUpdateSnapshot {
        let before = self.completed_checks.load(Ordering::Acquire);
        let _turn = self.check_gate.lock().await;
        if self.completed_checks.load(Ordering::Acquire) != before {
            return self.status_snapshot();
        }
        let i = detect_installability();
        let cur_ver = {
            let mut g = self.lock();
            g.snap.can_install_in_place = i.can_install_in_place;
            g.snap.install_block_reason = i.block_reason;
            if g.busy() {
                return g.snap.clone();
            }
            g.snap.phase = AppUpdatePhase::Checking;
            g.snap.failure = None;
            let (s, v) = (g.snap.clone(), g.snap.current_version.clone());
            drop(g);
            emit(app, &s);
            v
        };
        let res = match (feed_res, plat) {
            (Ok(None), _) | (Ok(Some(_)), None) => Ok(None),
            (Err(e), _) => {
                tracing::warn!(target: "updater", reason = ?e, "update feed invalid");
                Err("invalid_manifest")
            }
            (Ok(Some(f)), Some(p)) => match build_http_client(loopback) {
                Ok(c) => fetch_and_verify_manifest(&c, &f, &cur_ver, p, loopback)
                    .await
                    .map(Some),
                Err(_) => Err("unreachable"),
            },
        };
        let snap = self.settle_check(res);
        self.completed_checks.fetch_add(1, Ordering::AcqRel);
        emit(app, &snap);
        snap
    }

    fn settle_check(
        &self,
        res: Result<Option<VerifiedManifestOutcome>, &'static str>,
    ) -> AppUpdateSnapshot {
        let mut g = self.lock();
        g.snap.checked_at_ms = Some(chrono::Utc::now().timestamp_millis());
        let outcome = match res {
            Ok(None) => {
                g.clear(AppUpdatePhase::Unconfigured);
                "unconfigured"
            }
            Ok(Some(VerifiedManifestOutcome::UpToDate)) => {
                g.clear(AppUpdatePhase::UpToDate);
                "up_to_date"
            }
            Ok(Some(VerifiedManifestOutcome::Available(v))) => {
                g.snap.phase = AppUpdatePhase::Available;
                g.snap.total_bytes = Some(v.size);
                g.snap.downloaded_bytes = 0;
                g.snap.available = Some(AvailableAppUpdate {
                    version: v.version.clone(),
                    pub_date: v.pub_date.clone(),
                    notes: v.notes.clone(),
                    total_bytes: v.size,
                });
                g.verified = Some(v);
                g.snap.failure = None;
                "available"
            }
            Err(m) => {
                if m == "unreachable" {
                    tracing::warn!(target: "updater", "update feed unreachable");
                }
                g.snap.phase = if g.verified.is_some() {
                    AppUpdatePhase::Available
                } else {
                    AppUpdatePhase::Idle
                };
                let msg = if m == "unreachable" { MSG_NET } else { MSG_BAD };
                g.snap.failure = Some(AppUpdateFailure {
                    message: msg.into(),
                    retryable: true,
                });
                m
            }
        };
        exec_runtime_metrics::inc(
            exec_runtime_metrics::APP_UPDATE_CHECKS_TOTAL,
            &[("outcome", outcome)],
        );
        g.snap.clone()
    }
}

pub(super) fn emit<R: Runtime>(app: Option<&AppHandle<R>>, snap: &AppUpdateSnapshot) {
    if let Some(a) = app {
        let _ = a.emit(EV_APP_UPDATE_STATUS, snap);
    }
}

pub(super) fn rec_install(outcome: &'static str) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_UPDATE_INSTALLS_TOTAL,
        &[("outcome", outcome)],
    );
}
