//! Storage-upgrade startup state shared by the native worker and one small UI.
//!
//! Existing databases are upgraded on a dedicated blocking thread before the
//! normal Exec windows are created. This coordinator contains only bounded,
//! payload-free progress and recovery state. SQLite remains owned by the worker.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::store::migrations::{MigrationPhase, MigrationPreflightError};
use crate::store::StoreOpenError;

pub(crate) const STARTUP_CHANGED_EVENT: &str = "startup:changed";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupSnapshot {
    pub status: &'static str,
    pub phase: &'static str,
    pub title: String,
    pub message: String,
    pub retryable: bool,
    pub required_additional_bytes: Option<u64>,
}

impl StartupSnapshot {
    fn phase(phase: MigrationPhase) -> Self {
        let (phase_name, message) = match phase {
            MigrationPhase::CheckingSpace => ("checking_space", "Checking available space"),
            MigrationPhase::CheckingConversations => (
                "checking_conversations",
                "Checking your saved conversations",
            ),
            MigrationPhase::UpdatingConversations => (
                "updating_conversations",
                "Updating your saved conversations",
            ),
            MigrationPhase::VerifyingUpdate => ("verifying_update", "Verifying the update"),
        };
        Self {
            status: "progress",
            phase: phase_name,
            title: "Preparing your conversations".into(),
            message: message.into(),
            retryable: false,
            required_additional_bytes: None,
        }
    }

    fn quitting() -> Self {
        Self {
            status: "quitting",
            phase: "stopping_safely",
            title: "Closing Exec safely".into(),
            message: "Your saved conversations will remain safe.".into(),
            retryable: false,
            required_additional_bytes: None,
        }
    }
}

pub(crate) struct StartupCoordinator {
    database_path: PathBuf,
    snapshot: Mutex<StartupSnapshot>,
    running: AtomicBool,
    quit_requested: AtomicBool,
    cancelled: Arc<AtomicBool>,
}

impl StartupCoordinator {
    pub(crate) fn new(database_path: PathBuf) -> Self {
        Self {
            database_path,
            snapshot: Mutex::new(StartupSnapshot::phase(MigrationPhase::CheckingSpace)),
            running: AtomicBool::new(false),
            quit_requested: AtomicBool::new(false),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(crate) fn database_path(&self) -> PathBuf {
        self.database_path.clone()
    }

    pub(crate) fn cancellation(&self) -> Arc<AtomicBool> {
        self.cancelled.clone()
    }

    pub(crate) fn begin(&self) -> bool {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        self.cancelled.store(false, Ordering::Release);
        self.quit_requested.store(false, Ordering::Release);
        true
    }

    pub(crate) fn phase(&self, app: &AppHandle, phase: MigrationPhase) {
        self.publish(app, StartupSnapshot::phase(phase));
    }

    pub(crate) fn fail(&self, app: &AppHandle, error: &StoreOpenError) {
        self.running.store(false, Ordering::Release);
        let snapshot = match error {
            StoreOpenError::Preflight(MigrationPreflightError::InsufficientSpace {
                required,
                available,
            }) => StartupSnapshot {
                status: "blocked",
                phase: "insufficient_space",
                title: "Exec needs more free space".into(),
                message: "Your existing data has not been changed.".into(),
                retryable: true,
                required_additional_bytes: Some(required.saturating_sub(*available)),
            },
            StoreOpenError::Preflight(MigrationPreflightError::Database(
                crate::store::migrations::MigrationError::InconsistentHistory { .. },
            )) => StartupSnapshot {
                status: "blocked",
                phase: "newer_exec_required",
                title: "Update Exec to continue".into(),
                message: "This version of Exec cannot open your saved conversations.".into(),
                retryable: false,
                required_additional_bytes: None,
            },
            _ => StartupSnapshot {
                status: "blocked",
                phase: "could_not_update",
                title: "Exec couldn't update your conversations".into(),
                message: "Your existing data has not been changed.".into(),
                retryable: true,
                required_additional_bytes: None,
            },
        };
        self.publish(app, snapshot);
    }

    pub(crate) fn finish_attempt(&self) {
        self.running.store(false, Ordering::Release);
    }

    pub(crate) fn request_quit(&self, app: &AppHandle) {
        self.quit_requested.store(true, Ordering::Release);
        self.cancelled.store(true, Ordering::Release);
        self.publish(app, StartupSnapshot::quitting());
        if !self.running.load(Ordering::Acquire) {
            app.exit(0);
        }
    }

    pub(crate) fn should_quit(&self) -> bool {
        self.quit_requested.load(Ordering::Acquire)
    }

    pub(crate) fn snapshot(&self) -> StartupSnapshot {
        self.snapshot.lock().unwrap().clone()
    }

    fn publish(&self, app: &AppHandle, snapshot: StartupSnapshot) {
        *self.snapshot.lock().unwrap() = snapshot.clone();
        if let Err(error) = app.emit(STARTUP_CHANGED_EVENT, snapshot) {
            eprintln!("[startup] failed to publish startup state: {error}");
        }
    }
}

#[tauri::command]
pub(crate) fn get_startup_state(
    coordinator: tauri::State<'_, Arc<StartupCoordinator>>,
) -> StartupSnapshot {
    coordinator.snapshot()
}

#[tauri::command]
pub(crate) fn retry_startup(
    app: AppHandle,
    coordinator: tauri::State<'_, Arc<StartupCoordinator>>,
) {
    crate::begin_storage_upgrade(app, coordinator.inner().clone());
}

#[tauri::command]
pub(crate) fn quit_startup(app: AppHandle, coordinator: tauri::State<'_, Arc<StartupCoordinator>>) {
    coordinator.request_quit(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_copy_is_user_facing_and_stable() {
        let snapshot = StartupSnapshot::phase(MigrationPhase::UpdatingConversations);
        assert_eq!(snapshot.status, "progress");
        assert_eq!(snapshot.title, "Preparing your conversations");
        assert_eq!(snapshot.message, "Updating your saved conversations");
        assert!(!snapshot.retryable);
    }

    #[test]
    fn begin_allows_only_one_upgrade_attempt() {
        let coordinator = StartupCoordinator::new(PathBuf::from("exec.db"));
        assert!(coordinator.begin());
        assert!(!coordinator.begin());
        coordinator.finish_attempt();
        assert!(coordinator.begin());
    }
}
