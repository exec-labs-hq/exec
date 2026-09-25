//! Asking the main thread for WebKit work from a worker thread, and waiting.
//!
//! The main thread never waits: `work` runs there and answers through the
//! sender when it (or WebKit's completion handler) is done. The worker waits
//! for that answer with a timeout, so a stuck WebKit call is bounded.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::Duration;

use tauri::AppHandle;

/// Run `work` on the main thread and wait up to `timeout` for its answer.
/// A panic there drops the sender, which ends the wait with an error rather
/// than a hang or an unwind into the OS. Call it from worker threads only:
/// on the main thread the wait would hold up the very work it waits for.
pub(crate) fn on_main_and_wait<T: Send + 'static>(
    app: &AppHandle,
    timeout: Duration,
    too_long: &str,
    work: impl FnOnce(SyncSender<T>) + Send + 'static,
) -> Result<T, String> {
    let (done, answer) = sync_channel::<T>(1);
    app.run_on_main_thread(move || {
        let _ = catch_unwind(AssertUnwindSafe(|| work(done)));
    })
    .map_err(|_| "The built-in browser is unavailable.".to_owned())?;
    answer
        .recv_timeout(timeout)
        .map_err(|_| too_long.to_owned())
}
