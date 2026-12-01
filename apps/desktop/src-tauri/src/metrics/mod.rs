//! Desktop metrics: consent, the install id, and scheduled upload to the Exec API.
//!
//! Every process records through `exec-runtime-metrics`. This module is the one
//! place that decides whether collection is allowed and ships what was collected:
//!
//! - Collection is on by default, with a switch in Settings, and `DO_NOT_TRACK=1`
//!   always wins. Turning it off discards anything not yet sent.
//! - An upload is scheduled by the first record after the last one, so an idle
//!   app runs no timer. Records are batched for a minute, then sent as deltas.
//! - Nothing is sent while signed out; the deltas wait in memory.
//! - On quit the unsent deltas are saved to disk and sent on the next launch.

pub(crate) mod commands;
mod run;
mod scheduler;
mod settings;
mod spool_wake;
mod upload;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager};

use crate::reliability::ServiceError;
use scheduler::{register_dirty_wake, upload_loop, wake_on_sign_in};
use settings::{MetricsConsentState, Paths};

static STATE: OnceLock<State> = OnceLock::new();

pub(crate) struct State {
    app: Option<AppHandle>,
    paths: Paths,
    blocked: bool,
    uploader_started: AtomicBool,
    spool_wake: Mutex<Option<spool_wake::SpoolWake>>,
}

impl State {
    fn new(app: Option<AppHandle>, paths: Paths, blocked: bool) -> Self {
        Self {
            app,
            paths,
            blocked,
            uploader_started: AtomicBool::new(false),
            spool_wake: Mutex::new(None),
        }
    }

    fn get() -> Option<&'static State> {
        STATE.get()
    }

    pub(crate) fn consent_state() -> MetricsConsentState {
        match Self::get() {
            Some(state) => MetricsConsentState {
                enabled: exec_runtime_metrics::is_enabled() && !state.blocked,
                locked_by_environment: state.blocked,
            },
            None => {
                let blocked = crate::oss::is_oss_mode()
                    || settings::blocked_by_environment(|name| std::env::var(name).ok());
                MetricsConsentState {
                    enabled: exec_runtime_metrics::is_enabled() && !blocked,
                    locked_by_environment: blocked,
                }
            }
        }
    }

    pub(crate) fn set_global_consent(allowed: bool) -> Result<MetricsConsentState, ServiceError> {
        let Some(state) = Self::get() else {
            let blocked = crate::oss::is_oss_mode()
                || settings::blocked_by_environment(|name| std::env::var(name).ok());
            if blocked {
                return Ok(MetricsConsentState {
                    enabled: false,
                    locked_by_environment: true,
                });
            }
            tracing::warn!(
                target: "metrics",
                code = "unavailable",
                "metrics state not initialized"
            );
            return Err(ServiceError::new(
                "unavailable",
                "Usage data settings are unavailable right now.",
                true,
            ));
        };
        state.set_consent(allowed, || {})
    }

    /// Applies the person's choice, lazily starting the uploader on first opt-in.
    fn set_consent(
        &self,
        allowed: bool,
        on_lazy_start: impl FnOnce(),
    ) -> Result<MetricsConsentState, ServiceError> {
        if self.blocked {
            return Ok(MetricsConsentState {
                enabled: false,
                locked_by_environment: true,
            });
        }
        if let Err(err) = settings::set_consent(&self.paths, allowed, false) {
            tracing::warn!(
                target: "metrics",
                kind = ?err.kind(),
                "usage data choice could not be saved"
            );
            return Err(ServiceError::new(
                "io_error",
                "Could not save your usage data setting. Try again.",
                true,
            ));
        }
        let on = settings::enabled(&self.paths, self.blocked);
        if on {
            if !self.activate_collection(false, on_lazy_start) {
                return Err(ServiceError::new(
                    "io_error",
                    "Could not start usage data collection. Try again.",
                    true,
                ));
            }
        } else {
            exec_runtime_metrics::set_enabled(false);
            let watcher = self
                .spool_wake
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
            drop(watcher);
            settings::discard_stored(&self.paths);
        }
        Ok(MetricsConsentState {
            enabled: exec_runtime_metrics::is_enabled(),
            locked_by_environment: false,
        })
    }

    fn activate_collection(&self, cold_launch: bool, on_first_start: impl FnOnce()) -> bool {
        if settings::install_id(&self.paths).is_err() {
            tracing::warn!(target: "metrics", "install id unavailable; usage data stays off");
            exec_runtime_metrics::set_enabled(false);
            return false;
        }
        exec_runtime_metrics::set_enabled(true);
        if let Some(pending) = exec_runtime_metrics::load_pending(&self.paths.pending()) {
            exec_runtime_metrics::absorb(&pending);
        }
        let unclean = run::begin(&self.paths);
        if cold_launch {
            exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);
            if unclean {
                exec_runtime_metrics::inc(exec_runtime_metrics::APP_UNCLEAN_EXITS_TOTAL, &[]);
            }
        }
        {
            let mut watcher = self.spool_wake.lock().unwrap_or_else(|e| e.into_inner());
            if watcher.is_none() {
                *watcher = spool_wake::SpoolWake::start(&self.paths);
            }
        }
        if self
            .uploader_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            on_first_start();
            if let Some(app) = &self.app {
                tauri::async_runtime::spawn(upload_loop(app.clone(), self.paths.clone()));
                wake_on_sign_in(app.clone());
            }
        }
        true
    }
}

fn resolve_metrics_directory(
    override_dir: Option<PathBuf>,
    isolated_qa: bool,
    qa_app_data: Option<PathBuf>,
    default_dir: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(dir) = override_dir.filter(|p| !p.as_os_str().is_empty()) {
        return Some(dir);
    }
    if isolated_qa {
        return Some(
            qa_app_data
                .unwrap_or_else(std::env::temp_dir)
                .join("qa-metrics"),
        );
    }
    default_dir
}

/// Starts metrics for this run. Call once, after native auth is registered.
pub(crate) fn install(app: AppHandle) {
    let base = resolve_metrics_directory(
        std::env::var_os("EXEC_METRICS_DIR").map(PathBuf::from),
        crate::qa::isolated(),
        app.path().app_data_dir().ok(),
        exec_runtime_metrics::default_directory(),
    );
    let Some(base) = base else {
        return;
    };
    register_dirty_wake();

    let paths = Paths::new(base);
    let blocked = crate::oss::is_oss_mode()
        || settings::blocked_by_environment(|name| std::env::var(name).ok());
    let on = settings::enabled(&paths, blocked);
    let _ = STATE.set(State::new(Some(app), paths, blocked));
    let Some(state) = State::get() else {
        return;
    };
    if !on {
        exec_runtime_metrics::set_enabled(false);
        if !blocked {
            settings::discard_stored(&state.paths);
        }
        run::end(&state.paths);
        return;
    }
    state.activate_collection(true, || {});
}

/// The supervised local processes whose recovery is counted.
#[derive(Clone, Copy)]
pub(crate) enum Child {
    Engine,
    VoiceInput,
}

/// Counts one recovery of a supervised process that was lost.
pub(crate) fn child_restarted(child: Child) {
    let name = match child {
        Child::Engine => "engine",
        Child::VoiceInput => "voice_input",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::APP_CHILD_RESTARTS_TOTAL,
        &[("child", name)],
    );
}

/// Saves unsent deltas for the next launch. Call on the exit path.
pub(crate) fn persist_pending() {
    let Some(state) = State::get() else { return };
    let watcher = state
        .spool_wake
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    drop(watcher);
    run::end(&state.paths);
    if !exec_runtime_metrics::is_enabled() {
        return;
    }
    for batch in exec_runtime_metrics::drain_spool(&state.paths.spool()) {
        exec_runtime_metrics::absorb(&batch);
    }
    if let Some(batch) = exec_runtime_metrics::drain() {
        let _ = exec_runtime_metrics::save_pending(&state.paths.pending(), &batch);
    }
}

/// The registry and its on/off switch are process-wide, so tests that flip
/// them take turns.
#[cfg(test)]
pub(crate) fn global_test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
