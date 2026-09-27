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
const READY_TIMEOUT: Duration = Duration::from_secs(3);
const READY_INTERVAL: Duration = Duration::from_millis(50);

/// Create the agent display if needed and return its geometry once macOS has
/// given it a size. `None` means no usable display: callers must not guess one.
///
/// Blocks for a bounded time, so it must never be called on the main thread.
pub fn acquire_display(app: &AppHandle) -> Option<DisplayGeometry> {
    create_on_main_thread(app)?;
    // macOS finishes configuring a new display on the main run loop, so wait
    // here, off that loop, instead of inside the callback that created it.
    let state = app.try_state::<ComputerState>()?;
    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        let geom = state.display_geometry();
        if geom.is_ready() {
            return Some(geom);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(READY_INTERVAL);
    }
}

fn create_on_main_thread(app: &AppHandle) -> Option<DisplayGeometry> {
    let (sender, receiver) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let geom = catch_unwind(AssertUnwindSafe(|| {
            handle
                .try_state::<ComputerState>()
                .map(|state| state.acquire_display())
        }))
        .ok()
        .flatten();
        let _ = sender.send(geom);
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
