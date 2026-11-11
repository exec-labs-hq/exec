//! Serialize complete menu geometry transactions on the window's event thread.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

type Work = Box<dyn FnOnce() + Send>;
const WAIT: Duration = Duration::from_secs(2);
const UNAVAILABLE: &str = "That menu is not available.";

pub(super) fn run<T: Send + 'static>(
    on_main: bool,
    schedule: impl FnOnce(Work) -> Result<(), String>,
    change: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    run_with_timeout(on_main, schedule, change, WAIT)
}

pub(super) fn run_with_timeout<T: Send + 'static>(
    on_main: bool,
    schedule: impl FnOnce(Work) -> Result<(), String>,
    change: impl FnOnce() -> Result<T, String> + Send + 'static,
    timeout: Duration,
) -> Result<T, String> {
    if on_main {
        return change();
    }
    let (finished, result) = mpsc::sync_channel(1);
    let pending = Arc::new(AtomicBool::new(true));
    let scheduled = pending.clone();
    schedule(Box::new(move || {
        // A timed-out transaction still queued on the event loop must not change a later call.
        if scheduled.swap(false, Ordering::AcqRel) {
            let outcome =
                catch_unwind(AssertUnwindSafe(change)).unwrap_or_else(|_| Err(UNAVAILABLE.into()));
            let _ = finished.send(outcome);
        }
    }))?;
    match result.recv_timeout(timeout) {
        Ok(outcome) => outcome,
        Err(_) => {
            pending.store(false, Ordering::Release);
            Err(UNAVAILABLE.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{mpsc, Arc, Mutex};

    #[test]
    fn an_async_caller_changes_the_frame_on_the_window_thread() {
        let (queue, pending) = mpsc::sync_channel::<Work>(1);
        let (ready, owner) = mpsc::sync_channel(1);
        let window = std::thread::spawn(move || {
            ready.send(std::thread::current().id()).unwrap();
            if let Ok(work) = pending.recv() {
                work();
            }
        });
        let owner = owner.recv().unwrap();
        let observed = Arc::new(Mutex::new(None));
        let changed = observed.clone();
        let caller = std::thread::spawn(move || {
            run::<()>(
                false,
                |work| queue.send(work).map_err(|error| error.to_string()),
                move || {
                    *changed.lock().unwrap() = Some(std::thread::current().id());
                    Ok(())
                },
            )
        });
        assert_eq!(caller.join().unwrap(), Ok(()));
        window.join().unwrap();
        assert_eq!(*observed.lock().unwrap(), Some(owner));
    }

    #[test]
    fn a_window_thread_caller_runs_inline_without_waiting_on_itself() {
        let caller = std::thread::current().id();
        assert_eq!(
            run::<()>(
                true,
                |_| panic!("must not queue to this thread"),
                move || {
                    assert_eq!(std::thread::current().id(), caller);
                    Ok(())
                }
            ),
            Ok(())
        );
    }

    #[test]
    fn a_stalled_window_queue_times_out_and_discards_the_late_change() {
        let (queue, pending) = mpsc::sync_channel::<Work>(1);
        let changed = Arc::new(AtomicBool::new(false));
        let observed = changed.clone();
        let started = std::time::Instant::now();
        let outcome = run_with_timeout(
            false,
            |work| queue.send(work).map_err(|error| error.to_string()),
            move || {
                changed.store(true, Ordering::Release);
                Ok(())
            },
            Duration::from_millis(5),
        );
        assert_eq!(outcome, Err(UNAVAILABLE.into()));
        assert!(started.elapsed() < Duration::from_secs(1));
        pending.recv().unwrap()();
        assert!(!observed.load(Ordering::Acquire));
    }

    #[test]
    fn a_native_failure_reaches_the_waiting_caller() {
        let (queue, pending) = mpsc::sync_channel::<Work>(1);
        let window = std::thread::spawn(move || pending.recv().unwrap()());
        assert_eq!(
            run::<()>(
                false,
                |work| queue.send(work).map_err(|error| error.to_string()),
                || Err("window closed".into()),
            ),
            Err("window closed".into())
        );
        window.join().unwrap();
    }

    #[test]
    fn a_dispatch_failure_does_not_run_the_native_change() {
        assert_eq!(
            run::<()>(
                false,
                |_| Err("window closed".into()),
                || panic!("not queued")
            ),
            Err("window closed".into())
        );
    }
}
