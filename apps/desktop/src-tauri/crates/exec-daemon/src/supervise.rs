//! Daemon lifecycle: a shared shutdown signal and one ordered drain.
//!
//! "Graceful shutdown" is a state machine, not a hope. When the signal fires
//! the accept loop stops taking work and the drain runs a fixed order: quiesce
//! the harness host, close every PTY child, checkpoint SQLite, then release the
//! data root lock by dropping it. The order matters: children die before their
//! database is checkpointed, and the lock is the last thing to go.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::services::Services;

static SIGNALLED: AtomicBool = AtomicBool::new(false);

/// A cooperative shutdown flag shared by the accept loop and signal handler.
#[derive(Default)]
pub struct Shutdown {
    requested: AtomicBool,
}

impl Shutdown {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn request(&self) {
        self.requested.store(true, Ordering::SeqCst);
    }

    pub fn is_requested(&self) -> bool {
        self.requested.load(Ordering::SeqCst) || SIGNALLED.load(Ordering::SeqCst)
    }
}

/// Installs SIGINT and SIGTERM handlers that set the process shutdown flag.
///
/// The handler only stores an atomic, which is async-signal-safe. The accept
/// loop observes the flag and runs the drain on a normal thread.
pub fn install_signal_handlers() {
    #[cfg(unix)]
    unsafe {
        let handler = handle_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        libc::signal(libc::SIGINT, handler);
        libc::signal(libc::SIGTERM, handler);
    }
}

#[cfg(unix)]
extern "C" fn handle_signal(_signal: libc::c_int) {
    SIGNALLED.store(true, Ordering::SeqCst);
}

/// Requests a graceful shutdown from code rather than an OS signal. The accept
/// loop observes it within one poll and runs the same ordered drain.
pub fn request_shutdown() {
    SIGNALLED.store(true, Ordering::SeqCst);
}

/// Decides whether the owning process has exited. A process's parent only
/// changes when that parent dies (the child is reparented to init or a reaper),
/// so a changed parent is a race-free signal that the owner is gone. A daemon
/// with no real owner at boot (parent already init) has nothing to watch.
fn owner_has_exited(initial_ppid: i32, current_ppid: i32) -> bool {
    initial_ppid > 1 && current_ppid != initial_ppid
}

/// Shuts the daemon down when its owning process exits.
///
/// The desktop passes `--exit-with-parent` so a crashed or force-killed app can
/// never leave the engine orphaned while it still holds the data-root lock,
/// which would block the next launch. A standalone or cloud daemon omits the
/// flag and runs until signalled.
#[cfg(unix)]
pub fn watch_parent_exit() {
    let initial = unsafe { libc::getppid() };
    if initial <= 1 {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("execd-parent-watch".to_owned())
        .spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            let current = unsafe { libc::getppid() };
            if owner_has_exited(initial, current) {
                eprintln!("[execd] owner process exited; shutting down");
                request_shutdown();
                break;
            }
        });
}

#[cfg(not(unix))]
pub fn watch_parent_exit() {}

/// Runs the ordered shutdown drain exactly once.
pub fn drain(services: &Services) {
    eprintln!("[execd] draining: cancelling operations");
    services.operations.cancel_all();
    eprintln!("[execd] draining: stopping memory service");
    services.memory.stop();
    eprintln!("[execd] draining: quiescing harness host");
    services.harness.shutdown();
    eprintln!("[execd] draining: closing terminals");
    services.ptys.close_all();
    eprintln!("[execd] draining: checkpointing storage");
    services.store.checkpoint_wal_for_shutdown();
    eprintln!("[execd] drain complete");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requesting_shutdown_is_observable() {
        let shutdown = Shutdown::new();
        assert!(!shutdown.is_requested());
        shutdown.request();
        assert!(shutdown.is_requested());
    }

    #[test]
    fn owner_exit_is_detected_only_on_a_real_reparent() {
        // Owner alive: parent unchanged.
        assert!(!owner_has_exited(100, 100));
        // Owner died: reparented to init or a reaper.
        assert!(owner_has_exited(100, 1));
        assert!(owner_has_exited(100, 42));
        // No real owner at boot: nothing to watch, never a false shutdown.
        assert!(!owner_has_exited(1, 1));
        assert!(!owner_has_exited(0, 1));
    }
}
