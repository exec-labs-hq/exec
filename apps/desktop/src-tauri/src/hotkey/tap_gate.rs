//! Non-prompting Input Monitoring gate for the voice-key CGEventTap.
//!
//! Calling `CGEventTapCreate` before macOS Input Monitoring is granted prompts
//! at cold boot and exits the tap thread if declined. Waiting on the permission
//! monitor's non-prompting Input Monitoring signal keeps startup
//! silent with zero polling and activates hotkeys as soon as access is granted.

use std::sync::{Condvar, LazyLock, Mutex};

/// Maximum consecutive `CGEventTapCreate == NULL` resets under one continuous
/// `granted == true` span before staying parked until access toggles.
#[cfg(any(target_os = "macos", test))]
const MAX_CONSECUTIVE_RESETS: u8 = 3;

struct GateState {
    granted: bool,
    was_reset: bool,
    consecutive_resets: u8,
}

pub(crate) struct InputMonitoringGate {
    state: Mutex<GateState>,
    ready: Condvar,
}

impl InputMonitoringGate {
    pub(crate) const fn new(initial: bool) -> Self {
        Self {
            state: Mutex::new(GateState {
                granted: initial,
                was_reset: false,
                consecutive_resets: 0,
            }),
            ready: Condvar::new(),
        }
    }

    pub(crate) fn note(&self, granted: bool) {
        let mut guard = self.state.lock().unwrap();
        if !granted {
            guard.granted = false;
            guard.consecutive_resets = 0;
            return;
        }
        #[cfg(any(target_os = "macos", test))]
        if guard.consecutive_resets >= MAX_CONSECUTIVE_RESETS {
            return;
        }
        let became_granted = !guard.granted;
        guard.granted = true;
        if became_granted {
            guard.was_reset = false;
            self.ready.notify_all();
        }
    }

    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn reset(&self) {
        let mut guard = self.state.lock().unwrap();
        guard.granted = false;
        guard.was_reset = true;
        guard.consecutive_resets = guard.consecutive_resets.saturating_add(1);
    }

    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn wait_until_granted(&self, preflight: impl Fn() -> bool) {
        let mut guard = self.state.lock().unwrap();
        if guard.granted {
            return;
        }
        if !guard.was_reset && preflight() {
            guard.granted = true;
            return;
        }
        drop(guard);
        tracing::info!(target: "hotkey", "voice keys waiting for Input Monitoring access");
        let mut guard = self.state.lock().unwrap();
        while !guard.granted {
            if !guard.was_reset && preflight() {
                guard.granted = true;
                return;
            }
            guard = self.ready.wait(guard).unwrap();
        }
    }
}

fn tap_access_ready() -> bool {
    crate::permissions::is_input_monitoring_granted() && crate::permissions::is_event_tap_ready()
}

static GATE: LazyLock<InputMonitoringGate> =
    LazyLock::new(|| InputMonitoringGate::new(tap_access_ready()));

pub(crate) fn note_input_monitoring(granted: bool) {
    GATE.note(granted);
}

#[cfg(target_os = "macos")]
pub(crate) fn wait_until_input_monitoring_granted() {
    GATE.wait_until_granted(tap_access_ready);
}

#[cfg(target_os = "macos")]
pub(crate) fn reset_input_monitoring_gate() {
    GATE.reset();
}

/// RAII owner for a raw `TapState` pointer handed across CoreGraphics FFI.
#[cfg(target_os = "macos")]
pub(super) struct RawTapState<S>(pub(super) *mut S);

#[cfg(target_os = "macos")]
impl<S> RawTapState<S> {
    pub(super) fn new(state: S) -> Self {
        Self(Box::into_raw(Box::new(state)))
    }
}

#[cfg(target_os = "macos")]
impl<S> Drop for RawTapState<S> {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` came from `Box::into_raw`, and any `CFMachPort`
            // referencing it is invalidated and dropped before this guard drops.
            unsafe { drop(Box::from_raw(self.0)) };
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) enum TapOpenError {
    TapUnavailable,
    RunloopSourceFailed,
}

#[cfg(target_os = "macos")]
pub(super) fn open_tap_once<S, Port, Source>(
    state: S,
    create_port: impl FnOnce(*mut std::ffi::c_void) -> Option<Port>,
    invalidate_and_drop_port: impl FnOnce(Port),
    create_source: impl FnOnce(&Port) -> Result<Source, ()>,
) -> Result<(Source, Port, RawTapState<S>), TapOpenError> {
    let raw_state = RawTapState::new(state);
    let Some(port) = create_port(raw_state.0.cast()) else {
        return Err(TapOpenError::TapUnavailable);
    };
    match create_source(&port) {
        Ok(source) => Ok((source, port, raw_state)),
        Err(()) => {
            invalidate_and_drop_port(port);
            drop(raw_state);
            Err(TapOpenError::RunloopSourceFailed)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use super::{InputMonitoringGate, MAX_CONSECUTIVE_RESETS};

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

    #[test]
    fn stays_parked_when_tcc_is_granted_with_later_until_event_tap_is_ready() {
        let gate = Arc::new(InputMonitoringGate::new(false));
        let tcc_granted = Arc::new(AtomicBool::new(false));
        let tap_ready = Arc::new(AtomicBool::new(false));
        let woken = Arc::new(AtomicBool::new(false));

        let worker_gate = gate.clone();
        let worker_tcc = tcc_granted.clone();
        let worker_tap = tap_ready.clone();
        let worker_woken = woken.clone();
        let handle = std::thread::spawn(move || {
            worker_gate.wait_until_granted(|| {
                worker_tcc.load(Ordering::SeqCst) && worker_tap.load(Ordering::SeqCst)
            });
            worker_woken.store(true, Ordering::SeqCst);
        });

        // Person enables Input Monitoring in System Settings and clicks "Later".
        tcc_granted.store(true, Ordering::SeqCst);
        tap_ready.store(false, Ordering::SeqCst);
        gate.note(tcc_granted.load(Ordering::SeqCst) && tap_ready.load(Ordering::SeqCst));
        std::thread::sleep(Duration::from_millis(20));
        assert!(!woken.load(Ordering::SeqCst));

        // Event-tap access becomes live in WindowServer.
        tap_ready.store(true, Ordering::SeqCst);
        gate.note(tcc_granted.load(Ordering::SeqCst) && tap_ready.load(Ordering::SeqCst));
        handle.join().expect("worker wakes once tap is ready");
        assert!(woken.load(Ordering::SeqCst));
    }

    #[test]
    fn reset_after_failed_tap_parks_without_busy_spin_and_bounds_consecutive_retries() {
        let gate = Arc::new(InputMonitoringGate::new(true));
        let attempts = Arc::new(AtomicUsize::new(0));
        let preflight_calls = Arc::new(AtomicUsize::new(0));
        let tap_succeeds = Arc::new(AtomicBool::new(false));

        let worker_gate = gate.clone();
        let worker_attempts = attempts.clone();
        let worker_preflights = preflight_calls.clone();
        let worker_succeeds = tap_succeeds.clone();
        let handle = std::thread::spawn(move || loop {
            worker_gate.wait_until_granted(|| {
                worker_preflights.fetch_add(1, Ordering::SeqCst);
                true
            });
            worker_attempts.fetch_add(1, Ordering::SeqCst);
            if worker_succeeds.load(Ordering::SeqCst) {
                break;
            }
            worker_gate.reset();
        });

        // Initial wake runs attempt #1, resets, and parks without spinning on `preflight`.
        while attempts.load(Ordering::SeqCst) < 1 {
            std::thread::yield_now();
        }
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
        assert_eq!(preflight_calls.load(Ordering::SeqCst), 0);

        // Remaining bounded retries under continuous `note(true)` ticks.
        for expected in 2..=(MAX_CONSECUTIVE_RESETS as usize) {
            gate.note(true);
            while attempts.load(Ordering::SeqCst) < expected {
                std::thread::yield_now();
            }
        }
        std::thread::sleep(Duration::from_millis(20));
        // Further `note(true)` ticks stay parked once retry cap is reached.
        gate.note(true);
        gate.note(true);
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(
            attempts.load(Ordering::SeqCst),
            MAX_CONSECUTIVE_RESETS as usize
        );

        // Toggling `false -> true` clears the cap and activates the tap.
        tap_succeeds.store(true, Ordering::SeqCst);
        gate.note(false);
        gate.note(true);
        handle.join().expect("tap loop finishes after re-grant");
        assert_eq!(
            attempts.load(Ordering::SeqCst),
            (MAX_CONSECUTIVE_RESETS as usize) + 1
        );
    }
}
