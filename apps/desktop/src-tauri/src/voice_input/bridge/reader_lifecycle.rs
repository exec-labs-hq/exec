//! Let the exit path wait for the reader to finish forwarding durable captions.

use std::process::ChildStdout;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use tokio::sync::oneshot;

use super::{reader, Shared};

const DRAIN_GRACE: Duration = Duration::from_millis(200);

#[derive(Default)]
pub(super) struct ExitSignal {
    done: Mutex<bool>,
    changed: Condvar,
}

impl ExitSignal {
    pub(super) fn wait(&self) {
        let done = self
            .done
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let result = self
            .changed
            .wait_timeout_while(done, DRAIN_GRACE, |done| !*done);
        if result.is_ok_and(|(done, _)| !*done) {
            tracing::warn!(target: "voice-input", "reader drain exceeded exit deadline");
        }
    }

    fn finish(&self) {
        let mut done = self
            .done
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *done = true;
        self.changed.notify_all();
    }
}

pub(super) fn spawn(
    shared: Arc<Shared>,
    stdout: ChildStdout,
) -> oneshot::Receiver<Result<(), String>> {
    let (ready_tx, ready_rx) = oneshot::channel();
    std::thread::spawn(move || {
        reader::reader_main(&shared, stdout, ready_tx);
        shared.reader_exit.finish();
    });
    ready_rx
}
