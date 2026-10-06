//! Select a named test event without letting unrelated broadcasts extend the wait.
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use exec_daemon::client::DaemonEvent;

pub fn receive(
    receiver: &Receiver<DaemonEvent>,
    name: &str,
    timeout: Duration,
) -> Result<DaemonEvent, RecvTimeoutError> {
    let deadline = Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(RecvTimeoutError::Timeout);
        }
        let event = receiver.recv_timeout(remaining)?;
        if event.name == name {
            return Ok(event);
        }
    }
}
