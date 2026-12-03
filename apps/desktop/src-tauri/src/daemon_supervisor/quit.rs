//! The full desktop exit owns teardown of the packaged OSS backend.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

use super::{engine_unavailable, service, DaemonSupervisor};

// Launchd gives the engine 50 seconds for an orderly stop. This deadline also
// covers an in-flight registration and the final proof of data-root release.
const QUIT_WAIT: Duration = Duration::from_secs(60);
const OPEN: u8 = 0;
const DRAINING: u8 = 1;
const FINISHED: u8 = 2;
const RELAUNCHING: u8 = 3;

#[derive(Default)]
pub(super) struct FullQuit(AtomicU8);

#[derive(Debug, PartialEq, Eq)]
enum ExitAction {
    Start,
    Wait,
    Proceed,
}

impl FullQuit {
    fn request(&self) -> ExitAction {
        match self
            .0
            .compare_exchange(OPEN, DRAINING, Ordering::AcqRel, Ordering::Acquire)
        {
            Ok(_) => ExitAction::Start,
            Err(DRAINING) => ExitAction::Wait,
            Err(_) => ExitAction::Proceed,
        }
    }

    fn reserve_relaunch(&self) -> bool {
        self.0
            .compare_exchange(OPEN, RELAUNCHING, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn finish(&self) {
        self.0.store(FINISHED, Ordering::Release);
    }

    fn closing(&self) -> bool {
        matches!(self.0.load(Ordering::Acquire), DRAINING | FINISHED)
    }
}

impl DaemonSupervisor {
    pub(super) fn require_open(&self) -> Result<(), ServiceError> {
        if self.quit.closing() {
            return Err(engine_unavailable());
        }
        Ok(())
    }

    /// The updater opens the replacement instance before requesting exit.
    /// It must leave the service available to that instance's own supervisor.
    pub(crate) fn reserve_update_relaunch(&self) -> bool {
        !owns_service_on_full_quit(None) || self.quit.reserve_relaunch()
    }

    pub(crate) fn request_full_quit(
        self: &Arc<Self>,
        code: Option<i32>,
        api: &tauri::ExitRequestApi,
    ) {
        if !owns_service_on_full_quit(code) {
            return;
        }
        let action = self.quit.request();
        if action == ExitAction::Proceed {
            return;
        }
        // The native callback does not wait for launchctl, the daemon, or a
        // mutex. Tauri sends through a channel that can close while exiting.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| api.prevent_exit()));
        if action == ExitAction::Start {
            self.drain_after_quit(code.unwrap_or(0));
        }
    }

    fn drain_after_quit(self: &Arc<Self>, code: i32) {
        let owner = self.clone();
        tauri::async_runtime::spawn(async move {
            tracing::info!(target: "daemon-supervisor", "stopping OSS engine on quit");
            let supervisor = owner.clone();
            let deadline = Instant::now() + QUIT_WAIT;
            let drain = tauri::async_runtime::spawn_blocking(move || {
                service::unload_for_quit(&supervisor, deadline)
            });
            match tokio::time::timeout(QUIT_WAIT, drain).await {
                Ok(Ok(Ok(()))) => {
                    tracing::info!(target: "daemon-supervisor", "OSS engine stopped on quit")
                }
                Ok(Ok(Err(error))) => {
                    tracing::warn!(target: "daemon-supervisor", code = %error.code, "OSS engine stop did not complete")
                }
                Ok(Err(_)) | Err(_) => {
                    tracing::warn!(target: "daemon-supervisor", "OSS engine stop worker did not complete")
                }
            }
            owner.quit.finish();
            owner.app.exit(code);
        });
    }
}

fn owns_service_on_full_quit(code: Option<i32>) -> bool {
    service::stops_on_full_quit(
        service::managed_background(),
        crate::oss::is_oss_mode(),
        code == Some(tauri::RESTART_EXIT_CODE),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_quit_fences_work_and_repeated_exit_requests() {
        let quit = FullQuit::default();
        assert!(!quit.closing());
        assert_eq!(quit.request(), ExitAction::Start);
        assert!(quit.closing());
        assert_eq!(quit.request(), ExitAction::Wait);
        assert!(!quit.reserve_relaunch());
        quit.finish();
        assert_eq!(quit.request(), ExitAction::Proceed);
        assert!(quit.closing());
    }

    #[test]
    fn updater_relaunch_keeps_the_service_available() {
        let quit = FullQuit::default();
        assert!(quit.reserve_relaunch());
        assert!(!quit.closing());
        assert_eq!(quit.request(), ExitAction::Proceed);
    }
}
