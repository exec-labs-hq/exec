//! Holds the REAL observer cleanup and reports fixture faults without ever swallowing them.
//!
//! `RuntimeEventObserver::disconnected` locks `artifact_recovery_gate` on the bridge's reader thread, so
//! holding that gate keeps a real reader from finishing. One owner (the test) releases it, either with
//! `release` or by `Drop`, so an assertion unwind never leaves the gate held or a detached thread behind.
use std::time::{Duration, Instant};

use super::super::*;

static FAULTS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static RETAINED_THREADS: Mutex<Vec<std::thread::JoinHandle<()>>> = Mutex::new(Vec::new());

/// A fixture fault is printed, recorded and FAILS the test unless the thread is already unwinding
/// (so the original assertion stays visible and nothing double-panics).
pub(super) fn report_fault(message: String) {
    eprintln!("canvas fixture fault: {message}");
    FAULTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(message.clone());
    if !std::thread::panicking() {
        panic!("canvas fixture fault: {message}");
    }
}

pub(super) struct GateHold {
    release: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl GateHold {
    pub(super) fn take(r: &HarnessHostRuntime) -> Self {
        let gate = r.artifact_recovery_gate.clone();
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let (held, held_rx) = std::sync::mpsc::channel::<()>();
        let thread = std::thread::spawn(move || {
            let _guard = gate.lock().unwrap_or_else(|e| e.into_inner());
            let _ = held.send(());
            let _ = wait.recv_timeout(Duration::from_secs(30));
        });
        // The cleanup owner exists BEFORE the first fallible wait.
        let mut hold = Self {
            release: Some(release),
            thread: Some(thread),
        };
        if held_rx.recv_timeout(Duration::from_secs(5)).is_err() {
            hold.finish();
            report_fault("the recovery gate was not taken within 5 s".into());
        }
        hold
    }

    pub(super) fn release(mut self) {
        self.finish();
    }

    /// Signal release, then wait (finite, 5 s) for the thread. A thread that panicked, or is still
    /// blocked, is reported and, if still running, retained rather than detached.
    fn finish(&mut self) {
        if let Some(release) = self.release.take() {
            let _ = release.send(());
        }
        let Some(thread) = self.thread.take() else {
            return;
        };
        let end = Instant::now() + Duration::from_secs(5);
        while !thread.is_finished() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
        if thread.is_finished() {
            if thread.join().is_err() {
                report_fault("the gate-holder thread panicked".into());
            }
        } else {
            RETAINED_THREADS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(thread);
            report_fault("the gate-holder thread did not finish within 5 s; it is retained".into());
        }
    }
}

impl Drop for GateHold {
    fn drop(&mut self) {
        self.finish();
    }
}
