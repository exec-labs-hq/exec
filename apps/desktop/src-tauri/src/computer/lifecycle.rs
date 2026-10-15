//! Agent display lifecycle, always run on the main thread.
//!
//! `CGVirtualDisplay` was only ever created on the main thread, so creation and
//! removal stay there. Both run inside the event loop's callback, so a panic is
//! caught before it can cross that FFI boundary. The main queue also orders an
//! open that follows a close: the old display is gone before the new one exists.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::display::DisplayGeometry;
use super::state::ComputerState;

const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
const READY_TIMEOUT: Duration = Duration::from_secs(5);
const READY_INTERVAL: Duration = Duration::from_millis(50);

fn prepare_owned_display(
    geometry: DisplayGeometry,
    extend: impl FnOnce(u32) -> Result<(), i32>,
) -> Result<(), i32> {
    if !geometry.is_virtual {
        return Err(-1);
    }
    if geometry.is_ready() {
        Ok(())
    } else {
        extend(geometry.display_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mirrored_display_is_extended_instead_of_only_waited_on() {
        let mirrored = DisplayGeometry {
            display_id: 113,
            is_virtual: true,
            width: 0.0,
            height: 0.0,
            ..DisplayGeometry::default()
        };
        let mut called = false;
        assert_eq!(
            prepare_owned_display(mirrored, |id| {
                assert_eq!(id, 113);
                called = true;
                Ok(())
            }),
            Ok(())
        );
        assert!(called);
    }

    #[test]
    fn primary_fallback_is_never_accepted_as_an_agent_display() {
        assert!(prepare_owned_display(DisplayGeometry::default(), |_| {
            panic!("must not configure a physical display")
        })
        .is_err());
    }

    #[test]
    fn configuration_retry_is_bounded_and_only_for_cannot_complete() {
        let ready = DisplayGeometry {
            is_virtual: true,
            ..DisplayGeometry::default()
        };
        let mut attempts = 0;
        assert_eq!(
            wait_for_display(Duration::from_secs(1), || {
                attempts += 1;
                Some(if attempts == 1 { Err(1001) } else { Ok(ready) })
            }),
            Some(ready)
        );
        assert_eq!(attempts, 2);
        attempts = 0;
        assert!(wait_for_display(Duration::from_secs(1), || {
            attempts += 1;
            Some(Err(1002))
        })
        .is_none());
        assert_eq!(attempts, 1);
        assert!(wait_for_display(Duration::ZERO, || Some(Err(1001))).is_none());
    }
}

/// Create the agent display if needed and return its geometry once macOS has
/// given it a size. `None` means no usable display: callers must not guess one.
///
/// Blocks for a bounded time, so it must never be called on the main thread.
pub fn acquire_display(app: &AppHandle) -> Option<DisplayGeometry> {
    let display = wait_for_display(READY_TIMEOUT, || create_on_main_thread(app));
    if display.is_none() {
        let _ = release_display(app);
    }
    display
}

fn wait_for_display(
    timeout: Duration,
    mut attempt: impl FnMut() -> Option<Result<DisplayGeometry, i32>>,
) -> Option<DisplayGeometry> {
    let deadline = Instant::now() + timeout;
    loop {
        match attempt()? {
            Ok(geometry) if !geometry.is_virtual => return None,
            Ok(geometry) if geometry.is_ready() => return Some(geometry),
            Ok(_) | Err(1001) => {}
            Err(_) => return None,
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(READY_INTERVAL);
    }
}

fn create_on_main_thread(app: &AppHandle) -> Option<Result<DisplayGeometry, i32>> {
    let (sender, receiver) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = catch_unwind(AssertUnwindSafe(|| {
            let state = handle.try_state::<ComputerState>()?;
            let geometry = state.acquire_display();
            Some(
                prepare_owned_display(geometry, super::display::extend_display)
                    .map(|()| state.display_geometry()),
            )
        }))
        .ok()
        .flatten();
        let _ = sender.send(result);
    })
    .ok()?;
    receiver.recv_timeout(ACQUIRE_TIMEOUT).ok().flatten()
}

/// Remove the agent display. Returns without waiting, so any thread may call it.
pub fn release_display(app: &AppHandle) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            if let Some(state) = handle.try_state::<ComputerState>() {
                state.release_display();
            }
        }));
    })
    .map_err(|_| "Computer use could not be closed.".to_owned())
}
