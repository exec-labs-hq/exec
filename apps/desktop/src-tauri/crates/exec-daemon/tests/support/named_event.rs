//! Select a named test event without letting unrelated broadcasts extend the wait.
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use exec_daemon::client::DaemonEvent;

pub fn receive(
    receiver: &Receiver<DaemonEvent>,
    name: &str,
    timeout: Duration,
) -> Result<DaemonEvent, RecvTimeoutError> {
    receive_counting_skipped(receiver, name, timeout).map(|(event, _)| event)
}

/// Like `receive`, also returning how many other events arrived first. Background broadcasts
/// share the subscription's sequence, so the target's sequence is that count plus one.
pub fn receive_counting_skipped(
    receiver: &Receiver<DaemonEvent>,
    name: &str,
    timeout: Duration,
) -> Result<(DaemonEvent, u64), RecvTimeoutError> {
    let deadline = Instant::now() + timeout;
    let mut skipped = 0;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(RecvTimeoutError::Timeout);
        }
        let event = receiver.recv_timeout(remaining)?;
        if event.name == name {
            return Ok((event, skipped));
        }
        skipped += 1;
    }
}
