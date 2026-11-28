//! Non-prompting Input Monitoring gate for the voice-key CGEventTap.
//!
//! Calling `CGEventTapCreate` before macOS Input Monitoring is granted prompts
//! at cold boot and exits the tap thread if declined. Waiting on the permission
//! monitor's non-prompting `CGPreflightListenEventAccess` signal keeps startup
//! silent with zero polling and activates hotkeys as soon as access is granted.

use std::sync::{Condvar, LazyLock, Mutex};

pub(crate) struct InputMonitoringGate {
    granted: Mutex<bool>,
    ready: Condvar,
}

impl InputMonitoringGate {
    pub(crate) const fn new(initial: bool) -> Self {
        Self {
            granted: Mutex::new(initial),
            ready: Condvar::new(),
        }
    }

    pub(crate) fn note(&self, granted: bool) {
        let mut guard = self.granted.lock().unwrap();
        let became_granted = !*guard && granted;
        *guard = granted;
        if became_granted {
            self.ready.notify_all();
        }
    }

    pub(crate) fn wait_until_granted(&self, preflight: impl Fn() -> bool) {
        if preflight() {
            self.note(true);
            return;
        }
        tracing::info!(target: "hotkey", "voice keys waiting for Input Monitoring access");
        let mut guard = self.granted.lock().unwrap();
        while !*guard && !preflight() {
            guard = self.ready.wait(guard).unwrap();
        }
        *guard = true;
    }
}

static GATE: LazyLock<InputMonitoringGate> =
    LazyLock::new(|| InputMonitoringGate::new(crate::permissions::is_input_monitoring_granted()));

pub(crate) fn note_input_monitoring(granted: bool) {
    GATE.note(granted);
}

#[cfg(target_os = "macos")]
pub(crate) fn wait_until_input_monitoring_granted() {
    GATE.wait_until_granted(crate::permissions::is_input_monitoring_granted);
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    use super::InputMonitoringGate;

    #[test]
    fn blocks_without_polling_until_input_monitoring_is_granted() {
        let gate = Arc::new(InputMonitoringGate::new(false));
        let entered = Arc::new(AtomicBool::new(false));
        let woken = Arc::new(AtomicBool::new(false));

        let worker_gate = gate.clone();
        let worker_entered = entered.clone();
        let worker_woken = woken.clone();
        let handle = std::thread::spawn(move || {
            worker_entered.store(true, Ordering::SeqCst);
            worker_gate.wait_until_granted(|| false);
            worker_woken.store(true, Ordering::SeqCst);
        });

        while !entered.load(Ordering::SeqCst) {
            std::thread::yield_now();
        }
        assert!(!woken.load(Ordering::SeqCst));
        gate.note(false);
        assert!(!woken.load(Ordering::SeqCst));
        gate.note(true);
        handle.join().expect("worker wakes cleanly");
        assert!(woken.load(Ordering::SeqCst));
    }
}
